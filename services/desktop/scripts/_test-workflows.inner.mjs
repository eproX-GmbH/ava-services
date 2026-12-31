// Inner runner (tsx) — W1 Workflows: Expressions, Trace-Compiler,
// Struktur-Validierung. Die Engine selbst haengt an Electron (UiBridge)
// und wird hier nicht instanziiert.

// tsx liefert die TS-Module hier als CJS; Named-Imports scheitern am
// CJS-Lexer fuer einige Dateien — daher ueber default/Namespace laden.
const load = async (p) => {
  const m = await import(p);
  return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m;
};
const { evaluate, resolveValue, referencedNodeNames } = await load("../src/main/workflows/expressions.ts");
const { compileConversation } = await load("../src/main/workflows/compiler.ts");
const { validateDefinition, parseDefinition } = await load("../src/main/workflows/store.ts");
const { resultToItems, uebersprungeneAus, uebersprungenHinweise } = await load("../src/main/workflows/runner-items.ts");

const failures = [];
function assert(cond, msg) {
  if (cond) console.log(`  ok  ${msg}`);
  else {
    console.log(`  FAIL ${msg}`);
    failures.push(msg);
  }
}
function throws(fn, msg) {
  try {
    fn();
    assert(false, `${msg} (kein Fehler)`);
  } catch {
    assert(true, msg);
  }
}

const ctx = {
  json: { name: "Aumann Beelen GmbH", matchScore: 83, finanzen: { kassenbestand: 250000 }, tags: ["a", "b"] },
  itemIndex: 0,
  inputItems: [{ json: { name: "A", matchScore: 83 } }, { json: { name: "B", matchScore: 12 } }],
  nodeOutput: (n) => (n === "Kandidaten" ? [{ json: { discoveryId: "aumann.com", stadt: "Beelen" } }] : undefined),
  pairedIndex: () => 0,
  vars: { mindestScore: 80 },
  run: { index: 0, executionId: "ex_1", workflowName: "Test", dryRun: false },
};

console.log("Expressions");
assert(evaluate("$json.matchScore >= $vars.mindestScore", ctx) === true, "Vergleich mit $vars");
assert(evaluate("$json.finanzen.kassenbestand > 100000 && $json.name.includes('GmbH')", ctx) === true, "verschachtelt + String-Methode");
assert(evaluate("$('Kandidaten').item.json.discoveryId", ctx) === "aumann.com", "$('Node').item.json");
assert(evaluate("$input.all().filter(i => i.json.matchScore >= 80).length", ctx) === 1, "Pfeilfunktion in filter");
assert(evaluate("$input.count", ctx) === 2, "$input.count");
assert(evaluate("$json.tags.map(t => t.toUpperCase()).join(',')", ctx) === "A,B", "map + join");
assert(evaluate("$json.fehlt ?? 'leer'", ctx) === "leer", "??-Operator");
assert(evaluate("$json.matchScore > 50 ? 'heiss' : 'kalt'", ctx) === "heiss", "Ternaer");
assert(typeof evaluate("$now", ctx) === "string", "$now");
assert(resolveValue("Hallo {{ $json.name }}, Score {{ $json.matchScore }}", ctx) === "Hallo Aumann Beelen GmbH, Score 83", "Interpolation");
assert(resolveValue("{{ $json.finanzen }}", ctx).kassenbestand === 250000, "reine Expression liefert Objekt");
assert(resolveValue({ to: ["{{ $json.name }}"], n: 1 }, ctx).to[0] === "Aumann Beelen GmbH", "rekursiv in Objekten");
throws(() => evaluate("$json.constructor.constructor('return 1')()", ctx), "Prototyp-Zugriff verboten");
throws(() => evaluate("process.exit(1)", ctx), "unbekannter Bezeichner verboten");
throws(() => evaluate("$json.name = 'x'", ctx), "Zuweisung verboten");
assert(referencedNodeNames({ a: "{{ $('Kandidaten').item.json.x }}", b: ["{{ $('Mail').first() }}"] }).sort().join(",") === "Kandidaten,Mail", "referencedNodeNames");

console.log("Platzhalter");
const { findPlaceholders, applyPlaceholders } = await load("../src/main/workflows/placeholders.ts");
const refs = findPlaceholders({ text: 'Kasse: $kassenbestand ?? "kein Kassenbestand bekannt", AP: $ansprechpartner_vertrieb', cond: "{{ $umsatz > 1000000 && $json.x }}", n: 1 });
assert(refs.map((r) => r.name).sort().join(",") === "ansprechpartner_vertrieb,kassenbestand,umsatz", `Platzhalter erkannt (${refs.map((r) => r.name).join(",")})`);
assert(refs.find((r) => r.name === "kassenbestand").fallback === "kein Kassenbestand bekannt", "Fallback geparst");
assert(refs.every((r) => r.name !== "json"), "$json ist kein Platzhalter");
const hw = [];
const applied = applyPlaceholders({ text: 'Kasse: $kassenbestand ?? "kein Kassenbestand bekannt", AP: $ansprechpartner_vertrieb', cond: "{{ $umsatz > 1000000 && $json.x }}" }, { kassenbestand: null, ansprechpartner_vertrieb: "Jonas Bölter", umsatz: 2500000 }, hw);
assert(applied.text === "Kasse: kein Kassenbestand bekannt, AP: Jonas Bölter", `Fallback + Text eingesetzt (${applied.text})`);
assert(applied.cond === "{{ 2500000 > 1000000 && $json.x }}", `in Expression als Literal (${applied.cond})`);
assert(hw.length === 0, "kein Hinweis, wenn Fallback greift");
const hw2 = [];
applyPlaceholders("$fehlt", {}, hw2);
assert(hw2.length === 1, "Hinweis bei fehlendem Wert ohne Fallback");

console.log("resultToItems");
assert(resultToItems({ items: [{ id: 1 }, { id: 2 }] }, undefined, 0).length === 2, "Listen-Schluessel items");
assert(resultToItems({ ok: true, transactionId: "t1" }, undefined, 3)[0].json.transactionId === "t1", "Objekt → ein Item");
assert(resultToItems({ data: { rows: [{ a: 1 }] } }, "data.rows", 0).length === 1, "outputPath");

{
  const h = [];
  const a = resultToItems({ hinweis: "nur offene", candidates: [{ discoveryId: "d1" }, { discoveryId: "d2" }] }, "rows", 0, h);
  if (a.length !== 2 || !h.some((x) => /outputPath „rows“ nicht/.test(x))) throw new Error("outputPath-Fallback: " + JSON.stringify({ n: a.length, h }));
  const h2 = [];
  const b = resultToItems({ hinweis: "x", treffer: [{ a: 1 }] }, undefined, 0, h2);
  if (b.length !== 1 || !h2.some((x) => /„treffer“ verwendet/.test(x))) throw new Error("einziges Array-Feld: " + JSON.stringify({ n: b.length, h2 }));
  const h3 = [];
  const c = resultToItems({ hinweis: "keine offenen", candidates: [] }, undefined, 0, h3);
  if (c.length !== 0 || !h3.some((x) => /leere Liste „candidates“ — keine offenen/.test(x))) throw new Error("leere Liste: " + JSON.stringify(h3));
  console.log("  ok  outputPath-Fallback + Diagnose");
}

{
  // PM-2026-0121: zehn Eintraege, zwei Gruende; fremde Listen und fehlende Gruende zaehlen nicht.
  const nicht = "Die Firma steht nicht in „Meine Firmen“.";
  const eintraege = [...Array.from({ length: 7 }, (_, i) => ({ status: "uebersprungen", companyName: `Firma ${i + 1}`, person: null, grund: nicht })), { status: "uebersprungen", companyId: "c9", person: "Erika Beispiel", grund: "Die Firma ruht." }, { status: "angelegt", grund: "x" }, { status: "uebersprungen" }];
  const h = uebersprungenHinweise(uebersprungeneAus({ hinweise: ["y"], eintraege }));
  assert(h.length === 2 && h[0] === `7 Einträge übersprungen (Firma 1; Firma 2; Firma 3; Firma 4; Firma 5; …): ${nicht}` && h[1] === "Ein Eintrag übersprungen (Erika Beispiel, c9): Die Firma ruht.", `Uebersprungenes je Grund: ${JSON.stringify(h)}`);
  assert(uebersprungeneAus(null).length === 0 && uebersprungeneAus({ vorgaenge: ["t1"] }).length === 0 && uebersprungeneAus("x").length === 0, "ohne Uebersprungenes nichts");
}

{
  // PM-2026-0067: Ein Datensatz mit Unterobjekten und genau einer Liste (Firma mit sicCodes)
  // bleibt EIN Item; eine Huelle aus Liste und Angaben wird weiter entfaltet.
  const h = [];
  const firma = resultToItems({ companyId: "c1", name: "Beta AG", steckbrief: { ort: "Herford" }, sicCodes: [{ code: "28" }, { code: "29" }] }, undefined, 0, h);
  if (firma.length !== 1 || firma[0].json.companyId !== "c1" || h.some((x) => /sicCodes/.test(x))) throw new Error("Datensatz entfaltet: " + JSON.stringify({ n: firma.length, h }));
  const huelle = resultToItems({ total: 2, hinweis: "x", daten: [{ a: 1 }, { a: 2 }] }, undefined, 0, []);
  if (huelle.length !== 2) throw new Error("Huelle nicht entfaltet: " + huelle.length);
  console.log("  ok  Datensatz bleibt ein Item, Huelle wird entfaltet");
}

{
  // PM-2026-0067: typeof wird ausgewertet; was die Auswertung nicht kann, meldet schon das Speichern.
  const ctx = { json: { name: " Beta " }, itemIndex: 0, inputItems: [], nodeOutput: () => undefined, pairedIndex: () => undefined, vars: {}, run: { index: 0, executionId: "x", workflowName: "x", dryRun: false } };
  if (evaluate('typeof $json.name === "string" && $json.name.trim() !== ""', ctx) !== true) throw new Error("typeof mit && und trim");
  const { ausdrucksProbleme } = await load("../src/main/workflows/expressions.ts");
  if (ausdrucksProbleme({ condition: '{{ typeof $json.name === "string" && $json.name.trim() !== "" }}' }).length !== 0) throw new Error("typeof faelschlich gemeldet");
  const p = ausdrucksProbleme({ condition: "{{ $json.a; $json.b }}" });
  if (p.length !== 1 || !/mehrere Ausdrücke/.test(p[0])) throw new Error("Compound nicht gemeldet: " + JSON.stringify(p));
  const def = { nodes: [{ id: "n0", name: "Start", type: "trigger", position: [0, 0], parameters: {} }, { id: "n1", name: "F", type: "filter", position: [1, 0], parameters: { condition: "{{ $json.a; $json.b }}" } }], connections: { Start: { main: [[{ node: "F", index: 0 }]] } } };
  if (!validateDefinition(def, () => true).some((x) => x.node === "F" && /nicht unterstützt/.test(x.message))) throw new Error("Speichern meldet Compound nicht");
  console.log("  ok  typeof erlaubt, unzulaessige Syntax beim Speichern gemeldet");
}

console.log("Compiler");
const messages = [
  { id: "m1", role: "user", content: "welche ansprechpartner bei aumann?", createdAt: 1 },
  { id: "m2", role: "assistant", content: "", createdAt: 2, toolCalls: [{ id: "c0", name: "tool_load", args: { names: ["x"] } }] },
  { id: "m3", role: "tool", content: JSON.stringify({ loaded: 1 }), toolCallId: "c0", createdAt: 3 },
  { id: "m4", role: "assistant", content: "", createdAt: 4, toolCalls: [{ id: "c1", name: "crm_search_hubspot_companies", args: { query: "Aumann Beelen" } }] },
  { id: "m5", role: "tool", content: JSON.stringify({ items: [{ id: "8626", name: "Aumann Beelen GmbH", domain: "aumann.com" }] }), toolCallId: "c1", createdAt: 5 },
  { id: "m6", role: "assistant", content: "", createdAt: 6, toolCalls: [{ id: "c2", name: "crm_list_hubspot_associations", args: { fromObjectType: "companies", fromObjectId: "8626", toObjectType: "contacts" } }] },
  { id: "m7", role: "tool", content: JSON.stringify({ associations: [{ toObjectId: "111" }, { toObjectId: "222" }] }), toolCallId: "c2", createdAt: 7 },
  { id: "m8", role: "assistant", content: "", createdAt: 8, toolCalls: [{ id: "c3", name: "crm_introspect_hubspot_contact", args: { objectId: "111" } }] },
  { id: "m9", role: "tool", content: JSON.stringify({ properties: { firstname: "Jonas" } }), toolCallId: "c3", createdAt: 9 },
  { id: "m10", role: "assistant", content: "", createdAt: 10, toolCalls: [{ id: "c4", name: "crm_introspect_hubspot_contact", args: { objectId: "222" } }] },
  { id: "m11", role: "tool", content: JSON.stringify({ properties: { firstname: "Christian" } }), toolCallId: "c4", createdAt: 11 },
];
const draft = compileConversation(messages, { toolAllowed: () => true });
assert(draft.nodes.length === 4, `Start + 3 Tool-Nodes (${draft.nodes.length})`);
assert(draft.nodes.every((n) => n.type !== "tool" || n.parameters.tool !== "tool_load"), "Meta-Tool ausgelassen");
const assoc = draft.nodes.find((n) => n.parameters.tool === "crm_list_hubspot_associations");
assert(typeof assoc.parameters.args.fromObjectId === "string" && assoc.parameters.args.fromObjectId.includes("$('"), "ID aus Vorgaenger-Ergebnis → Expression");
const intro = draft.nodes.find((n) => n.parameters.tool === "crm_introspect_hubspot_contact");
assert(intro.mode === "perItem", "wiederholte Aufrufe zu einem perItem-Node gefaltet");
assert(String(intro.parameters.args.objectId).includes("$('"), "variierendes Argument → Expression auf Vorgaenger");
assert(Object.keys(draft.connections).length === 3, "lineare Kanten");

console.log("Schema");
const basis = {
  id: "wf_s", name: "S", description: "", version: 1, enabled: true, createdAt: "x", updatedAt: "x", createdBy: "agent",
  origin: { kind: "chat" }, variables: {}, connections: {},
  nodes: [{ id: "n0", name: "Start", type: "trigger", position: [0, 0], parameters: {} }],
};
let schemaOk = true;
try { parseDefinition({ ...basis, trigger: { kind: "manual" } }); } catch (e) { schemaOk = false; console.log("   ", e.message); }
assert(schemaOk, "manueller Trigger ohne companySource/filter validiert (Regression v0.1.595)");
schemaOk = true;
try { parseDefinition({ ...basis, trigger: { kind: "schedule", at: "07:00", weekdays: [1, 2] } }); } catch (e) { schemaOk = false; console.log("   ", e.message); }
assert(schemaOk, "Zeitplan ohne companySource validiert");
schemaOk = true;
try { parseDefinition({ ...basis, trigger: { kind: "event", event: "radar.newHot" } }); } catch (e) { schemaOk = false; console.log("   ", e.message); }
assert(schemaOk, "Ereignis-Trigger ohne filter validiert");
let schemaFehler = false;
try { parseDefinition({ ...basis, trigger: { kind: "schedule", companySource: { minScore: 80 } } }); } catch { schemaFehler = true; }
assert(schemaFehler, "companySource ohne kind wird abgelehnt");

console.log("Normalisierung (Trigger/Variablen)");
const { normalizeTrigger, normalizeVariables } = await load("../src/main/workflows/store.ts");
{
  const a = normalizeTrigger(undefined); if (a.trigger.kind !== "manual") throw new Error("trigger undefined → manual");
  const b = normalizeTrigger({}); if (b.trigger.kind !== "manual" || !b.hinweis) throw new Error("trigger {} → manual + Hinweis");
  const c = normalizeTrigger({ type: "schedule", at: "07:00" }); if (c.trigger.kind !== "schedule" || c.trigger.at !== "07:00" || "type" in c.trigger) throw new Error("type-Alias");
  const d = normalizeTrigger({ event: "radar.newHot" }); if (d.trigger.kind !== "event") throw new Error("event ohne kind");
  const e = normalizeTrigger("manuell"); if (e.trigger.kind !== "manual") throw new Error("string manuell");
  const v = normalizeVariables({ mindestScore: 90, name: { value: "x" }, voll: { label: "L", type: "number", value: 1 } });
  if (v.mindestScore.type !== "number" || v.mindestScore.value !== 90 || v.mindestScore.label !== "mindestScore") throw new Error("Skalar-Variable");
  if (v.name.type !== "string" || v.name.label !== "name") throw new Error("{value}-Variable");
  if (v.voll.label !== "L") throw new Error("volle Variable unveraendert");
  parseDefinition({ ...basis, trigger: normalizeTrigger({ type: "manual" }).trigger, variables: v });
  console.log("  ok");
}

console.log("Abhaengigkeiten");
{
  const { nodeRequirements, waitStages, dependencyProblems, stagesForPlaceholder } = await load("../src/shared/workflow-dependencies.ts");
  const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
  eq(stagesForPlaceholder("kassenbestand"), ["companyPublication"], "kassenbestand");
  eq(stagesForPlaceholder("umsatz_letztes_jahr"), ["companyPublication"], "umsatz");
  eq(stagesForPlaceholder("geschaeftsfuehrer"), ["structuredContent"], "gf");
  eq(stagesForPlaceholder("ansprechpartner_vertrieb"), ["companyContact"], "ansprechpartner");
  eq(stagesForPlaceholder("branche"), ["companyProfile"], "unbekannt → Profil");
  const ai = { name: "Mail", type: "ai", parameters: { prompt: "Kasse: $kassenbestand ?? \"unbekannt\"; GF {{ $company.register.legalForm }}" } };
  eq(nodeRequirements(ai).map((r) => r.stage).sort(), ["companyPublication", "structuredContent"], "Node-Anforderungen");
  eq(nodeRequirements({ ...ai, dependsOn: ["website"] }).map((r) => r.stage).sort(), ["companyPublication", "structuredContent", "website"], "dependsOn ergaenzt");
  eq(nodeRequirements({ name: "x", type: "filter", parameters: { condition: "{{ $json.a > 1 }}" } }), [], "keine Anforderung");
  // Werkzeuge, deren Ergebnis an Stufen haengt: der Tool-Node wartet auf Register (samt Gesellschafterliste) und Kontakte.
  eq(nodeRequirements({ name: "GGF", type: "tool", parameters: { tool: "company_entscheider", args: { companyId: "{{ $json.companyId }}", nur: "ggf" } } }).map((r) => r.stage).sort(), ["companyContact", "structuredContent"], "company_entscheider braucht Register und Kontakte");
  eq(nodeRequirements({ name: "G", type: "tool", parameters: { tool: "company_shareholders", args: { companyId: "X" } } }).map((r) => r.stage), ["structuredContent"], "company_shareholders braucht das Register");
  eq(nodeRequirements({ name: "H", type: "tool", parameters: { tool: "heute_vormerken", args: { companyId: "X" } } }), [], "Werkzeug ohne Stufenbezug");
  const def = { ...basis, nodes: [
    { id: "n0", name: "Start", type: "trigger", position: [0, 0], parameters: {} },
    { id: "n1", name: "Warten", type: "wait", position: [1, 0], parameters: { transactionId: "{{ $json.transactionId }}" } },
    { id: "n2", name: "Bericht", type: "subworkflow", position: [2, 0], parameters: { workflowId: "sub1" } },
  ], connections: { Start: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Bericht", index: 0 }]] } } };
  const sub1 = { ...basis, id: "sub1", name: "Sub", nodes: [{ id: "s0", name: "Start", type: "trigger", position: [0, 0], parameters: {} }, ai], connections: {} };
  const w = waitStages(def, def.nodes[1], (id) => (id === "sub1" ? sub1 : null));
  eq(w.stufen.sort(), ["companyProfile", "companyPublication", "structuredContent"], "Warten automatisch inkl. Sub-Workflow");
  if (!w.automatisch) throw new Error("automatisch erwartet");
  const defBis = { ...def, nodes: def.nodes.map((n) => (n.name === "Warten" ? { ...n, parameters: { ...n.parameters, bis: ["companyProfile"] } } : n)) };
  const probs = dependencyProblems(defBis, (id) => (id === "sub1" ? sub1 : null));
  if (probs.length !== 1 || !/Jahresabschluesse/.test(probs[0].message)) throw new Error("Validierungs-Hinweis erwartet: " + JSON.stringify(probs));
  if (dependencyProblems(def, (id) => (id === "sub1" ? sub1 : null)).length !== 0) throw new Error("automatisch → kein Hinweis");
  console.log("  ok");
}

console.log("Node-Normalisierung (Agent-Eingaben)");
{
  const { normalizeNodeInput } = await load("../src/main/workflows/store.ts");
  const a = normalizeNodeInput({ name: "Radar", type: "tool:discovery_candidates", args: { limit: 200 } });
  if (a.fehler || a.node.type !== "tool" || a.node.parameters.tool !== "discovery_candidates" || a.node.parameters.args.limit !== 200) throw new Error("tool:x → tool: " + JSON.stringify(a));
  const b = normalizeNodeInput({ name: "Radar", type: "tool", tool: "discovery_candidates", parameters: { limit: 200 } });
  if (b.fehler || b.node.parameters.tool !== "discovery_candidates" || b.node.parameters.args.limit !== 200) throw new Error("tool auf Node-Ebene + Argumente ohne args: " + JSON.stringify(b));
  const c = normalizeNodeInput({ name: "Filter", type: "filter", condition: "{{ $json.x < 90 }}" });
  if (c.fehler || c.node.parameters.condition !== "{{ $json.x < 90 }}") throw new Error("condition auf Node-Ebene");
  const d = normalizeNodeInput({ name: "Radar", type: "tool", parameters: { limit: 200 } });
  if (!d.fehler || !/parameters\.tool/.test(d.fehler)) throw new Error("tool ohne Namen muss klar scheitern: " + JSON.stringify(d));
  const e = normalizeNodeInput({ name: "Ok", type: "tool", parameters: { tool: "telegram_send_message", args: { text: "x" } } });
  if (e.fehler || e.hinweise.length !== 0) throw new Error("korrekte Eingabe unveraendert");
  console.log("  ok");
}

console.log("freiesObjekt unter stripUnknown");
{
  const yup = (await import("yup")).default ?? (await import("yup"));
  const { freiesObjekt } = await load("../src/main/workflows/store.ts");
  const schema = yup.object({ parameters: freiesObjekt().default({}), connections: freiesObjekt().required(), alt: yup.object().optional() });
  const r = schema.validateSync({ parameters: { tool: "telegram_send_message", args: { text: "x" } }, connections: { Start: { main: [[{ node: "B", index: 0 }]] } }, alt: { a: 1 } }, { stripUnknown: true });
  if (r.parameters.tool !== "telegram_send_message" || r.parameters.args.text !== "x") throw new Error("parameters gestrippt: " + JSON.stringify(r));
  if (!r.connections.Start) throw new Error("connections gestrippt");
  if (r.alt && Object.keys(r.alt).length > 0) console.log("  (Hinweis: yup.object() ohne Shape behaelt Schluessel in dieser yup-Version)");
  let fehler = null; try { schema.validateSync({ parameters: "nein", connections: {} }, { stripUnknown: true }); } catch (e) { fehler = e.message; }
  if (!fehler) throw new Error("String als parameters muss scheitern");
  console.log("  ok");
}

console.log("Modellstufen-Gate");
{
  const { pruefeModellstufe } = await load("../src/main/workflows/modellstufe.ts");
  const a = pruefeModellstufe("anthropic", "claude-opus-5"); if (!a.erlaubt) throw new Error("Opus muss erlaubt sein: " + JSON.stringify(a));
  const b = pruefeModellstufe("openai", "gpt-5.6-sol"); if (!b.erlaubt) throw new Error("Sol muss erlaubt sein");
  const c = pruefeModellstufe("openai", "gpt-4o-mini"); if (c.erlaubt || !/Stufe S/.test(c.meldung) || !/gpt-4o-mini/.test(c.meldung)) throw new Error("mini muss blockiert sein: " + JSON.stringify(c));
  const d = pruefeModellstufe("ollama", "llama3.2:3b"); if (d.erlaubt) throw new Error("lokal blockiert");
  const e = pruefeModellstufe("openai", null); if (e.erlaubt || !/kein Modell/.test(e.meldung)) throw new Error("ohne Modell blockiert");
  console.log("  ok");
}

console.log("Validierung");
const def = {
  id: "wf_1", name: "T", description: "", version: 1, enabled: true, createdAt: "x", updatedAt: "x", createdBy: "user",
  origin: { kind: "manual" }, variables: {}, trigger: { kind: "manual" },
  settings: { executionOrder: "v1", timeoutMinutes: 60, maxItemsPerRun: 500, autonomy: "inherit", maxMailsPerDay: 20, notifyOnFinish: true },
  nodes: [
    { id: "n0", name: "Start", type: "trigger", position: [0, 0], parameters: {} },
    { id: "n1", name: "Scan", type: "tool", position: [1, 0], parameters: { tool: "discovery_candidates", args: {} } },
    { id: "n2", name: "Filter", type: "filter", position: [2, 0], parameters: { condition: "{{ $('Scan').item.json.x }}" } },
  ],
  connections: { Start: { main: [[{ node: "Scan", index: 0 }]] }, Scan: { main: [[{ node: "Filter", index: 0 }]] } },
};
assert(validateDefinition(def, () => true).length === 0, "gueltige Definition ohne Probleme");
assert(validateDefinition({ ...def, connections: { ...def.connections, Filter: { main: [[{ node: "Scan", index: 0 }]] } } }, () => true).some((p) => p.message.includes("Zyklus")), "Zyklus ohne Loop erkannt");
assert(validateDefinition(def, (t) => t !== "discovery_candidates").some((p) => p.message.includes("nicht verfuegbar")), "unbekanntes Tool gemeldet");
assert(validateDefinition({ ...def, nodes: [...def.nodes, { id: "n3", name: "X", type: "filter", position: [3, 0], parameters: { condition: "{{ $('Gibtsnicht').item }}" } }] }, () => true).some((p) => p.message.includes("unbekannten Node")), "Expression auf unbekannten Node gemeldet");

console.log("Feld-Hinweise beim Speichern (Umsetzungskatalog B6)");
{
  const { feldHinweise } = await load("../src/main/workflows/feld-hinweise.ts");
  const mitBedingung = (condition, extra = {}) => ({ ...def, nodes: [...def.nodes.slice(0, 2), { ...def.nodes[2], parameters: { condition }, ...extra }] });
  const h = feldHinweise(mitBedingung("{{ ($json.matchScore ?? 0) >= 80 && !$json.registerZugeordnet }}"));
  assert(h.length === 1 && h[0].node === "Filter" && /Handelsregister/.test(h[0].message) && /inMeinerListe/.test(h[0].message), `Bedingung auf registerZugeordnet bekommt einen Hinweis: ${JSON.stringify(h)}`);
  assert(validateDefinition(mitBedingung("{{ !$json.registerZugeordnet }}"), () => true).length === 0, "der Hinweis blockiert den Lauf nicht (kein Problem)");
  assert(feldHinweise(mitBedingung("{{ !$json.inMeinerListe }}")).length === 0, "inMeinerListe: kein Hinweis");
  assert(feldHinweise(mitBedingung("{{ !$json.bereitsInAva }}")).length === 0, "bereitsInAva (gleiche Bedeutung wie inMeinerListe): kein Hinweis");
  assert(feldHinweise(mitBedingung("{{ !$json.registerZugeordnet }}", { disabled: true })).length === 0, "abgeschalteter Schritt: kein Hinweis");
}

if (failures.length > 0) {
  console.error(`\n${failures.length} Fehler`);
  process.exit(1);
}
console.log("\nalle Tests ok");

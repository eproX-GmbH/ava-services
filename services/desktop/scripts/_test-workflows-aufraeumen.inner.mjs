// Neu importierte Firmen am Ende eines Laufs aufraeumen (PM-2026-0093) und die Rueckschau ueber
// Laeufe (PM-2026-0097): echte Engine, echter Dienst, echtes Werkzeug; Gateway und Import erfunden.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const load = async (p) => { const m = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { WorkflowService } = await load("../src/main/workflows/index.ts");
const { buildWorkflowTools } = await load("../src/main/agent/tools/workflows.ts");
const { buildHeuteTools } = await load("../src/main/agent/tools/heute.ts");
const { HeuteDienst } = await load("../src/main/heute/dienst.ts");
const { DEFAULT_WORKFLOW_SETTINGS } = await load("../src/shared/workflow-types.ts");
const { zeitraumAus } = await load("../src/main/workflows/zeitraum.ts");

let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const fertig = { state: "completed" };
const offen = { state: "in_progress" };
const zellen = (z) => ({ masterData: fertig, structuredContent: fertig, companyPublication: fertig, website: fertig, companyProfile: fertig, companyContact: z, companyEmail: z });

/** Erfundene Umgebung: Liste „Meine Firmen“, Vorgaenge, ein Import-Werkzeug und die echte Heute-Liste. */
function umgebung({ vorhanden = ["ALT1", "ALT2"], importe = [["ALT1", "NEU1", "NEU2"]], stand = () => fertig, listeLesbar = () => true, listeVon = (l) => l, fragt = false, autonomie = "mutating", autonomous = true } = {}) {
  const liste = new Set(vorhanden);
  const tx = new Map();
  const aktionen = [];
  const calls = [];
  let n = 0;
  const gatewayRequest = async (path, opts) => {
    calls.push(`${opts?.method ?? "GET"} ${path}`);
    if (path.startsWith("/v1/companies/matrix")) {
      if (!listeLesbar(calls)) throw new Error("gateway 502");
      const q = new URL(path, "http://x").searchParams;
      const [seite, groesse] = [Number(q.get("pageNumber")), Number(q.get("pageSize"))];
      return { count: liste.size, companies: listeVon([...liste], calls).slice((seite - 1) * groesse, seite * groesse).map((companyId) => ({ companyId, name: `${companyId} GmbH` })) };
    }
    const p = /\/v1\/transactions\/([^/]+)\/pipeline/.exec(path);
    if (p) return { transactionId: p[1], totalCompanies: tx.get(p[1]).length, stages: [], unavailableStages: [], rows: tx.get(p[1]).map((companyId) => ({ companyId, cells: zellen(stand(companyId)) })) };
    const f = /\/v1\/(?:companies|firmen)\/([^/]+)(\/hold|\/zustand)?$/.exec(path);
    if (f && opts?.method) {
      aktionen.push(`${opts.method}${f[2] ?? ""} ${f[1]}${opts.body?.zustand ? ` ${opts.body.zustand}` : ""}`);
      if (opts.method === "DELETE") liste.delete(f[1]);
      return { ok: true };
    }
    throw new Error(`gateway 400 (${path})`);
  };
  const kontakte = { firmenkontakt: { telefon: ["+49 5221 1 0"] }, personen: [{ personId: "k1", name: "Gerda Beispiel", rolle: "Geschäftsführerin", telefon: "+49 5221 1 12", linkedin: "https://www.linkedin.com/in/gerda" }] };
  let kontakteDa = true;
  const heute = new HeuteDienst({
    dir: mkdtempSync(join(tmpdir(), "aufraeumen-heute-")), alerts: () => [], relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => {},
    kontakte: async () => (kontakteDa === true ? kontakte : kontakteDa),
    laeufe: (seit) => service.laeufeSeit(seit),
  });
  const tools = new Map();
  const registry = { get: (name) => tools.get(name), list: () => [...tools.values()] };
  const service = new WorkflowService({
    registry, providers: { getStatus: () => ({ ready: true }) }, getAutonomyLevel: () => autonomie, getTier: () => null, isSignedIn: () => true, emit: () => {}, audit: () => {}, notify: () => {},
    featureEnabled: () => true, gatewayRequest, heuteFesthalten: (ids) => heute.festhalten(ids), getActorId: () => "a",
  }, mkdtempSync(join(tmpdir(), "aufraeumen-wf-")));
  for (const t of buildWorkflowTools({ getService: () => service, getChatModel: () => ({ provider: "anthropic", model: "claude-opus" }), getConversationMessages: () => [] })) tools.set(t.name, t);
  for (const t of buildHeuteTools({ get: () => heute, settings: () => null, erlaubt: () => true })) tools.set(t.name, t);
  tools.set("import_companies", {
    name: "import_companies", description: "", parameters: { type: "object", properties: {} }, parseArgs: (x) => x, preview: () => "",
    run: async (_args, c) => {
      if (fragt) await c.ui.confirmAction({ kind: "mutating", prompt: "Importieren?", confirmValue: "ja", options: [{ value: "ja", label: "Ja" }, { value: "nein", label: "Abbrechen" }] }, c.signal);
      const firmen = importe[Math.min(n, importe.length - 1)];
      const transactionId = `tx_${++n}`;
      tx.set(transactionId, firmen);
      for (const f of firmen) liste.add(f);
      return { transactionId, companies: firmen.map((companyId) => ({ companyId })) };
    },
  });
  const speichere = (nodes, connections, extra = {}) => service.save({ name: "Probe", description: "", nodes: nodes.map((x, i) => ({ id: `n${i}`, position: [i * 200, 100], parameters: {}, ...x })), connections, variables: {}, trigger: { kind: "manual" }, enabled: true, settings: { ...DEFAULT_WORKFLOW_SETTINGS, scope: "none", autonomous, ...extra } }, { createdBy: "user" });
  return { service, heute, tools, liste, aktionen, calls, tx, speichere, kontakteWeg: (v) => { kontakteDa = v; } };
}
const start = { name: "Start", type: "trigger" };
const imp = (name = "Import") => ({ name, type: "tool", mode: "allItems", parameters: { tool: "import_companies", args: {} } });
const vormerken = { name: "Heute", type: "tool", mode: "perItem", parameters: { tool: "heute_vormerken", args: { companyId: "{{ $json.companyId }}", companyName: "{{ $json.companyId }} GmbH", personName: "Gerda Beispiel", anlass: "Passt zum Profil" } } };
const auf = (args) => ({ name: "Aufräumen", type: "tool", parameters: { tool: "neue_firmen_aufraeumen", args } });
const kette = (...namen) => Object.fromEntries(namen.slice(0, -1).map((a, i) => [a, { main: [[{ node: namen[i + 1], index: 0 }]] }]));

console.log("Lead-Prüfung der Kontaktstrecken");
await pruefe("alle fünf Minuten, nur wer weiterkommt; der Spielraum am Registerportal geht mit; ohne Arbeit kein Lauf", async () => {
  const { setzePortalStand } = await load("../src/main/kontaktstrecke/portal-stand.ts");
  const anfragen = [];
  let dran = [{ leadId: "l1", companyId: "DE_1", companyName: "Eins GmbH" }, { leadId: "l2", companyId: "DE_2", companyName: null }];
  const geprueft = [];
  const meldungen = [];
  const tool = { name: "strecke_lead_pruefen", description: "", parameters: { type: "object", properties: {} }, parseArgs: (x) => x, preview: () => "", run: async (a) => { geprueft.push(a.companyId); return { urteil: "ok" }; } };
  const service = new WorkflowService({
    registry: { get: (n) => (n === tool.name ? tool : undefined), list: () => [tool] }, providers: { getStatus: () => ({ ready: true }) }, getAutonomyLevel: () => "mutating", getTier: () => null, isSignedIn: () => true, emit: () => {},
    audit: (e) => meldungen.push(e.action), notify: () => {}, featureEnabled: () => true, gatewayRequest: async (pfad) => { anfragen.push(pfad); return { items: dran }; }, getActorId: () => "a",
  }, mkdtempSync(join(tmpdir(), "pruefrunde-wf-")));
  service.save({
    name: "Strecke: Leads prüfen", description: "", variables: {}, enabled: true, settings: { ...DEFAULT_WORKFLOW_SETTINGS, scope: "company" }, origin: { kind: "manual" },
    nodes: [{ id: "n0", name: "Start", type: "trigger", position: [0, 0], parameters: {} }, { id: "n1", name: "Prüfen", type: "tool", mode: "allItems", confirmed: true, position: [200, 0], parameters: { tool: tool.name, args: { companyId: "{{ $company.companyId }}" } } }],
    connections: { Start: { main: [[{ node: "Prüfen", index: 0 }]] } },
    trigger: { kind: "schedule", intervalMinutes: 60, companySource: { kind: "strecke", streckeId: "ks_1", status: "pruefung", limit: 100 } },
  }, { createdBy: "user" });
  const echt = Date.now;
  let uhr = echt();
  Date.now = () => uhr;
  try {
    setzePortalStand(() => ({ frei: 77, offen: 4 }));
    await service.tick();
    assert.deepEqual(geprueft, ["DE_1", "DE_2"]);
    assert.equal(anfragen.at(-1), "/v1/kontaktstrecke/pruefbar?streckeId=ks_1&limit=100&portalFrei=77&portalOffen=4");
    uhr += 60_000;
    await service.tick();
    assert.equal(anfragen.length, 1, "eine Minute später noch nicht");
    uhr += 4 * 60_000;
    dran = [dran[0]];
    await service.tick();
    assert.deepEqual(geprueft, ["DE_1", "DE_2", "DE_1"], "dieselbe Firma darf nach fünf Minuten weiter, nicht erst nach dem Takt");
    dran = [];
    setzePortalStand(() => null);
    uhr += 5 * 60_000;
    await service.tick();
    assert.equal(anfragen.at(-1), "/v1/kontaktstrecke/pruefbar?streckeId=ks_1&limit=100", "ohne Abfragebuch schätzt das Gateway");
    assert.equal(geprueft.length, 3);
    assert.ok(!meldungen.includes("workflow.run.skipped") && !meldungen.includes("workflow.run.error"), meldungen.join());
  } finally {
    Date.now = echt;
    setzePortalStand(() => null);
  }
});

console.log("Neue Firmen aufräumen (PM-2026-0093)");
await pruefe("nur neu importierte Firmen werden entfernt; die vorhandene bleibt, Heute-Eintraege bleiben mit Weg und Anlass", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, imp(), vormerken, auf({ aktion: "entfernen" })], kette("Start", "Import", "Heute", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen.sort(), ["DELETE NEU1", "DELETE NEU2"]);
  assert.ok(u.liste.has("ALT1") && u.liste.has("ALT2") && !u.liste.has("NEU1"));
  assert.match(ex.summary, /Aus „Meine Firmen“ genommen: 2 neue Firmen/);
  assert.equal(ex.nodeRuns["Aufräumen"].length, 2, "einmal vorgemerkt, einmal ausgefuehrt");
  // Danach liefert das Gateway zu den Firmen nichts mehr: Die Eintraege bleiben, samt Durchwahl und Profil.
  u.kontakteWeg("nicht_im_bestand");
  await u.heute.abgleichen();
  const l = u.heute.liste().eintraege;
  assert.equal(l.length, 3);
  const neu1 = l.find((e) => e.companyId === "NEU1");
  assert.deepEqual(neu1.kanal, { art: "durchwahl", wert: "+49 5221 1 12" });
  assert.equal(neu1.weitereKanaele.find((k) => k.art === "linkedin").wert, "https://www.linkedin.com/in/gerda");
  assert.equal(neu1.grund, "Passt zum Profil");
});
await pruefe("gewartet wird, bis alle Firmen in jeder Stufe fertig sind; erst dann wird aufgeraeumt", async () => {
  let kontakteStufe = offen;
  const u = umgebung({ stand: (id) => (id === "NEU2" ? kontakteStufe : fertig) });
  const { workflow } = u.speichere([start, imp(), vormerken, auf({ aktion: "ruhen" })], kette("Start", "Import", "Heute", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "waiting");
  assert.equal(ex.waiting.aufraeumen, true);
  assert.deepEqual([ex.waiting.fertig, ex.waiting.offen], [2, 1]);
  assert.deepEqual(u.aktionen, []);
  assert.equal(await u.service.continueWaitingAll(), 0);
  assert.deepEqual(u.aktionen, []);
  kontakteStufe = fertig;
  assert.equal(await u.service.continueWaitingAll(), 1);
  assert.deepEqual(u.aktionen.sort(), ["PUT/zustand NEU1 ruhend", "PUT/zustand NEU2 ruhend"]);
  const danach = u.service.execution(workflow.id, ex.id);
  assert.equal(danach.status, "success");
  assert.equal(danach.importe.vorher, null, "gemerkte Liste wird verworfen");
  assert.equal(await u.service.continueWaitingAll(), 0, "kein zweites Mal");
});
await pruefe("nach Ablauf der Frist nur die fertigen Firmen; die offene wird mit Grund ausgelassen", async () => {
  const u = umgebung({ stand: (id) => (id === "NEU2" ? offen : fertig) });
  const { workflow } = u.speichere([start, imp(), auf({ aktion: "entfernen" })], kette("Start", "Import", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  ex.waiting.bis = new Date(Date.now() - 1000).toISOString();
  u.service.store.saveExecution(ex);
  await u.service.continueWaitingAll();
  assert.deepEqual(u.aktionen, ["DELETE NEU1"]);
  const letzte = u.service.execution(workflow.id, ex.id).nodeRuns["Aufräumen"].at(-1);
  assert.match(letzte.hinweise.join(" "), /NEU2 GmbH: Verarbeitung nach 7 Tagen nicht abgeschlossen/);
});
await pruefe("kommt niemand auf die Heute-Liste, wird trotzdem aufgeraeumt; aussetzen haelt nur die Verarbeitung an", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, imp(), { name: "Filter", type: "filter", parameters: { condition: "{{ false }}" } }, vormerken, auf({ aktion: "aussetzen" })], kette("Start", "Import", "Filter", "Heute", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen.sort(), ["PUT/hold NEU1", "PUT/hold NEU2"]);
});
await pruefe("umfang eingabe: nur die neuen Firmen, die beim Schritt ankommen", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, imp(), { name: "Filter", type: "filter", parameters: { condition: "{{ $json.companyId !== 'NEU1' }}" } }, auf({ aktion: "entfernen", umfang: "eingabe" })], kette("Start", "Import", "Filter", "Aufräumen"));
  await u.service.run(workflow.id, { trigger: "manual" });
  assert.deepEqual(u.aktionen, ["DELETE NEU2"], "ALT1 kam auch an, war aber schon da");
});
await pruefe("zwei Importe: Was zwischen den Importen von anderer Seite dazukam, zaehlt nicht als neu", async () => {
  const u = umgebung({ importe: [["NEU1"], ["NEU1", "VON_HAND", "NEU2"]] });
  // Waehrend des Laufs nimmt der Nutzer VON_HAND selbst auf.
  u.tools.set("firma_probe", { name: "firma_probe", description: "", parameters: {}, parseArgs: (x) => x, preview: () => "", run: async () => { u.liste.add("VON_HAND"); return { items: [{ companyId: "x" }] }; } });
  const { workflow } = u.speichere([start, imp("A"), { name: "Hand", type: "tool", mode: "allItems", parameters: { tool: "firma_probe", args: {} } }, imp("B"), auf({ aktion: "entfernen" })], kette("Start", "A", "Hand", "B", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen.sort(), ["DELETE NEU1", "DELETE NEU2"]);
});
await pruefe("„Meine Firmen“ vor dem Import auch im zweiten Anlauf nicht lesbar: Es wird nichts angefasst, und der Lauf sagt warum", async () => {
  const u = umgebung({ listeLesbar: (calls) => calls.length > 2 });
  const { workflow } = u.speichere([start, imp(), auf({ aktion: "entfernen" })], kette("Start", "Import", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen, []);
  assert.match(ex.nodeRuns["Aufräumen"].at(-1).hinweise.join(" "), /vorher nicht lesbar/);
});
await pruefe("lange Liste: alle Seiten; fehlt beim Blaettern eine Firma, bleibt alles unberuehrt", async () => {
  const viele = Array.from({ length: 450 }, (_, i) => `B${i}`);
  const u = umgebung({ vorhanden: viele, importe: [["B449", "NEU1"]] });
  const ablauf = (x) => x.speichere([start, imp(), auf({ aktion: "entfernen" })], kette("Start", "Import", "Aufräumen")).workflow.id;
  await u.service.run(ablauf(u), { trigger: "manual" });
  assert.deepEqual(u.aktionen, ["DELETE NEU1"]);
  // B449 rutscht waehrend des Lesens durch: Die Zahl stimmt nicht, also gilt der Stand als unbekannt.
  const luecke = umgebung({ vorhanden: viele, importe: [["B449", "NEU1"]], listeVon: (l, calls) => (calls.some((c) => c.includes("pipeline")) ? l : l.filter((x) => x !== "B449")) });
  const ex = await luecke.service.run(ablauf(luecke), { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(luecke.aktionen, []);
});
await pruefe("Import wartet auf Freigabe: Was der Nutzer inzwischen selbst aufnimmt, bleibt", async () => {
  const u = umgebung({ autonomous: false, autonomie: "none", fragt: true, importe: [["VON_HAND", "NEU1"]] });
  const { workflow } = u.speichere([start, imp(), { ...auf({ aktion: "entfernen" }), confirmed: true }], kette("Start", "Import", "Aufräumen"));
  const lauf = u.service.run(workflow.id, { trigger: "manual" });
  let a = [];
  for (let i = 0; i < 100 && a.length === 0; i++) { await new Promise((r) => setTimeout(r, 10)); a = u.service.approvals("open"); }
  assert.match(a[0].prompt, /Importieren\?/);
  u.liste.add("VON_HAND");
  u.service.decideApproval(a[0].id, true);
  const ex = await lauf;
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen, ["DELETE NEU1"]);
});
await pruefe("Import im Sub-Workflow zaehlt im Hauptablauf mit; der Schritt selbst gehoert nicht in den Sub-Workflow", async () => {
  const u = umgebung();
  const sub = u.speichere([start, imp()], kette("Start", "Import")).workflow;
  const haupt = u.speichere([start, { name: "Sub", type: "subworkflow", mode: "allItems", parameters: { workflowId: sub.id } }, auf({ aktion: "ruhen" })], kette("Start", "Sub", "Aufräumen"));
  assert.equal(haupt.hinweise.length, 0);
  const ex = await u.service.run(haupt.workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen.sort(), ["PUT/zustand NEU1 ruhend", "PUT/zustand NEU2 ruhend"]);
  const falsch = u.speichere([start, imp(), auf({ aktion: "ruhen" })], kette("Start", "Import", "Aufräumen")).workflow;
  const oben = u.speichere([start, { name: "Sub", type: "subworkflow", mode: "allItems", parameters: { workflowId: falsch.id } }], kette("Start", "Sub")).workflow;
  const ex2 = await u.service.run(oben.id, { trigger: "manual" });
  assert.equal(ex2.status, "error");
  assert.match(ex2.error, /gehört in den Hauptablauf/);
});
await pruefe("Heute-Eintrag nicht zu sichern (Kontakte nicht abrufbar): Die Firma bleibt in der Liste", async () => {
  const u = umgebung();
  u.kontakteWeg(null);
  const { workflow } = u.speichere([start, imp(), vormerken, auf({ aktion: "entfernen" })], kette("Start", "Import", "Heute", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.deepEqual(u.aktionen, []);
  assert.match(ex.nodeRuns["Aufräumen"].at(-1).hinweise.join(" "), /ließen sich nicht sichern/);
});
await pruefe("Trockenlauf: Vorschau, keine Aktion, kein Abruf der Firmenliste", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, auf({ aktion: "entfernen" })], kette("Start", "Aufräumen"));
  const ex = await u.service.run(workflow.id, { trigger: "manual", dryRun: true });
  assert.equal(ex.status, "success", ex.error);
  assert.deepEqual(u.aktionen, []);
  assert.match(ex.nodeRuns["Aufräumen"][0].hinweise.join(" "), /Trockenlauf: Es passiert nichts\. Im echten Lauf würde AVA am Ende alle Firmen aus „Meine Firmen“ nehmen, die dieser Lauf neu importiert hat\./);
  assert.equal(u.calls.length, 0);
});
await pruefe("nicht selbststaendig: Entfernen braucht eine Freigabe, eine Ablehnung laesst alles, wie es ist", async () => {
  const u = umgebung({ autonomous: false });
  const { workflow } = u.speichere([start, imp(), auf({ aktion: "entfernen" })], kette("Start", "Import", "Aufräumen"));
  const lauf = u.service.run(workflow.id, { trigger: "manual" });
  let a = [];
  for (let i = 0; i < 100 && a.length === 0; i++) { await new Promise((r) => setTimeout(r, 10)); a = u.service.approvals("open"); }
  assert.equal(a.length, 1);
  assert.match(a[0].prompt, /Am Ende des Laufs alle Firmen aus „Meine Firmen“ nehmen, die dieser Lauf neu importiert hat\?/);
  u.service.decideApproval(a[0].id, false);
  const ex = await lauf;
  assert.equal(ex.status, "error");
  assert.deepEqual(u.aktionen, []);
});
await pruefe("scheitert ein spaeterer Schritt, wird nicht aufgeraeumt", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, imp(), auf({ aktion: "entfernen" }), { name: "Stopp", type: "stop", parameters: { message: "kaputt" } }], kette("Start", "Import", "Aufräumen", "Stopp"));
  const ex = await u.service.run(workflow.id, { trigger: "manual" });
  assert.equal(ex.status, "error");
  assert.deepEqual(u.aktionen, []);
});
await pruefe("App mitten im Aufraeumen beendet: Der Lauf raeumt nach dem Neustart fertig auf", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, imp(), auf({ aktion: "entfernen" })], kette("Start", "Import", "Aufräumen"));
  u.liste.delete("NEU1");
  u.tx.set("tx_9", ["ALT1", "NEU1", "NEU2"]);
  u.liste.add("NEU2");
  u.service.store.saveExecution({ id: "ex_halb", workflowId: workflow.id, workflowName: "Probe", workflowVersion: 1, trigger: "manual", dryRun: false, status: "running", startedAt: new Date().toISOString(), nodeRuns: {}, aufraeumen: [{ node: "Aufräumen", aktion: "entfernen" }], importe: { vorher: ["ALT1", "ALT2"], vorgaenge: [{ id: "tx_9", dazu: [] }], begonnen: true } });
  await u.service.resumeInterrupted();
  assert.deepEqual(u.aktionen, ["DELETE NEU2"]);
  assert.equal(u.service.execution(workflow.id, "ex_halb").status, "success");
});
await pruefe("Hinweis beim Speichern, wenn kein Schritt Firmen importiert; im Chat ein klarer Verweis", async () => {
  const u = umgebung();
  const r = u.speichere([start, auf({ aktion: "ruhen" })], kette("Start", "Aufräumen"));
  assert.match(r.hinweise[0].message, /importiert kein Schritt Firmen/);
  assert.equal(u.speichere([start, imp(), auf({ aktion: "ruhen" })], kette("Start", "Import", "Aufräumen")).hinweise.length, 0);
  const chat = await u.tools.get("neue_firmen_aufraeumen").run({ aktion: "ruhen" }, { signal: new AbortController().signal, log: () => {}, ui: {} });
  assert.match(chat.error, /nur als Schritt eines Workflows/);
});

console.log("Rückschau (PM-2026-0097)");
await pruefe("Zeitraum: letzte 7 Tage ab Tagesbeginn, von/bis einschliesslich, leerer Zeitraum ist ein Fehler", () => {
  const jetzt = new Date(2026, 11, 28, 15, 0);
  assert.equal(zeitraumAus({}, jetzt).vonMs, new Date(2026, 11, 21).getTime());
  const z = zeitraumAus({ von: "2026-12-01", bis: "2026-12-05" }, jetzt);
  assert.equal(z.vonMs, new Date(2026, 11, 1).getTime());
  assert.equal(z.bisMs, new Date(2026, 11, 6).getTime() - 1);
  assert.ok(zeitraumAus({ von: "2027-01-05" }, jetzt).error);
});
await pruefe("workflow_laeufe: alle Laeufe des Zeitraums (nicht nur fuenf) mit Zaehlern; heute_verlauf kennt Laeufe aus der Zeit vor dem Protokoll", async () => {
  const u = umgebung();
  const { workflow } = u.speichere([start, vormerken], kette("Start", "Heute"));
  const vor = (tage) => new Date(Date.now() - tage * 86_400_000).toISOString();
  for (let i = 0; i < 12; i++) {
    u.service.store.saveExecution({
      id: `ex_alt${i}`, workflowId: workflow.id, workflowName: "Probe", workflowVersion: 1, trigger: "schedule", dryRun: i === 11, status: i === 3 ? "error" : "success", startedAt: vor(i < 10 ? i * 0.5 + 0.1 : 20), finishedAt: vor(i < 10 ? i * 0.5 + 0.05 : 20),
      snapshot: { nodes: workflow.nodes, connections: workflow.connections },
      nodeRuns: { Heute: [{ startedAt: vor(i < 10 ? i * 0.5 + 0.1 : 20), finishedAt: vor(i < 10 ? i * 0.5 + 0.05 : 20), status: "success", inputItems: 1, outputItems: [1], output: [[{ json: { status: i === 0 ? "uebersprungen" : i === 9 ? "angelegt" : "aufgefrischt", companyId: "NEU1", companyName: "NEU1 GmbH", person: "Gerda Beispiel", id: i === 0 ? undefined : "alt-id", grund: i === 0 ? "schon erledigt" : undefined } }]] }] },
    });
  }
  const c = { signal: new AbortController().signal, log: () => {}, ui: {} };
  const w = u.tools.get("workflow_laeufe");
  const r = await w.run(w.parseArgs({}), c);
  assert.equal(r.gesamt, 10);
  assert.deepEqual(r.jeStatus, { success: 9, error: 1 });
  assert.deepEqual(r.laeufe[9].heuteListe, { angelegt: 1, aufgefrischt: 0, wieder_offen: 0, uebersprungen: 0 });
  assert.equal((await w.run(w.parseArgs({ tage: 30, limit: 3 }), c)).laeufe.length, 3);
  assert.match((await w.run(w.parseArgs({ workflow: "gibtsnicht" }), c)).error, /nicht gefunden/);
  const h = u.tools.get("heute_verlauf");
  const v = await h.run(h.parseArgs({}), c);
  assert.deepEqual(v.zaehler, { angelegt: 1, aufgefrischt: 8, wieder_offen: 0, uebersprungen: 1 });
  assert.equal(v.personenAufDerListe, 1);
  assert.equal(v.ergebnisse[0].statusText, "übersprungen");
  assert.equal(v.ergebnisse[0].grund, "schon erledigt");
  assert.equal(v.ergebnisse[1].heute, "unbekannt");
  assert.equal(v.ergebnisse[1].workflow, "Probe");
  // Ein echter Lauf danach steht im Protokoll und nicht doppelt in beiden Quellen.
  u.liste.add("NEU1");
  const ex = await u.service.run(workflow.id, { trigger: "manual", inputItems: [{ json: { companyId: "NEU1" } }] });
  const jetzt = await h.run(h.parseArgs({ executionId: ex.id }), c);
  assert.equal(jetzt.gesamt, 1);
  assert.equal(jetzt.ergebnisse[0].heute, "offen");
  // Der Trockenlauf von vor 20 Tagen hat nichts uebergeben.
  assert.equal((await h.run(h.parseArgs({ tage: 30 }), c)).gesamt, 12);
});

console.log(fehler ? `\n${fehler} Fehler.` : "\nAufräumen und Rückschau ok");
process.exit(fehler ? 1 : 0);

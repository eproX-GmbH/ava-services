// Laeufe im Chat abbrechen und Verarbeitung pausieren (Befund Patrick 2026-12-04):
// WorkflowService.unterwegs()/abbrechen(), Werkzeuge workflow_cancel und verarbeitung_steuern.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import W0 from "../src/main/workflows/index.ts";
import T0 from "../src/main/agent/tools/workflows.ts";
import V0 from "../src/main/agent/tools/verarbeitung.ts";
const W = W0.default ?? W0;
const T = T0.default ?? T0;
const V = V0.default ?? V0;
let fehler = 0;
const pruefe = async (name, fn) => { try { await fn(); console.log(`  ok   ${name}`); } catch (e) { fehler++; console.log(`  FEHL ${name}\n       ${e.stack ?? e.message}`); } };

const ereignisse = [];
const dienst = () =>
  new W.WorkflowService(
    {
      registry: { get: () => undefined, list: () => [] },
      providers: { getStatus: () => ({ ready: true }) },
      getAutonomyLevel: () => "none",
      getTier: () => null,
      isSignedIn: () => true,
      featureEnabled: () => true,
      emit: (f) => ereignisse.push(f.kind),
      audit: () => {},
      notify: () => {},
      gatewayRequest: async () => ({}),
    },
    mkdtempSync(join(tmpdir(), "wf-steuerung-")),
  );
const anlegen = (s, name) => s.store.save({ name, description: "", nodes: [{ id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} }, { id: "n1", position: [200, 0], name: "Warten", type: "wait", parameters: { transactionId: "tx_abcdefgh" } }], connections: { Start: { main: [[{ node: "Warten", index: 0 }]] } }, trigger: { kind: "manual" } }, { createdBy: "user" });
const wartend = (s, def, id) => {
  const ex = { id, workflowId: def.id, workflowName: def.name, workflowVersion: 1, trigger: "schedule", dryRun: false, status: "waiting", startedAt: new Date().toISOString(), nodeRuns: { Warten: [{ startedAt: new Date().toISOString(), status: "success", inputItems: 1, outputItems: [0] }] }, waiting: { node: "Warten", transactionId: "tx_abcdefgh", stufen: [], weitergegeben: [], seit: new Date().toISOString(), bis: new Date(Date.now() + 86_400_000).toISOString(), fertig: 1, offen: 3 } };
  s.store.saveExecution(ex);
  return ex;
};
const ui = (antwort) => { const fragen = []; return { fragen, ctx: { signal: new AbortController().signal, log: () => {}, ui: { confirmAction: async (f) => { fragen.push(f); return antwort; } } } }; };
const werkzeug = (liste, name) => liste.find((t) => t.name === name);
const wfTools = (s) => T.buildWorkflowTools({ getService: () => s, getChatModel: () => ({ provider: "openai", model: "x" }) });

console.log("Dienst");
await pruefe("unterwegs listet wartende Laeufe, je Workflow filterbar", () => {
  const s = dienst();
  const a = anlegen(s, "Tagesbericht");
  const b = anlegen(s, "Wochenplan");
  wartend(s, a, "ex_a1");
  wartend(s, a, "ex_a2");
  wartend(s, b, "ex_b1");
  assert.equal(s.unterwegs().length, 3);
  assert.deepEqual(s.unterwegs(a.id).map((e) => e.id).sort(), ["ex_a1", "ex_a2"]);
});
await pruefe("abbrechen beendet wartende Laeufe; danach ist nichts mehr unterwegs", () => {
  const s = dienst();
  const a = anlegen(s, "Tagesbericht");
  wartend(s, a, "ex_a1");
  wartend(s, a, "ex_a2");
  const weg = s.abbrechen(s.unterwegs(a.id));
  assert.equal(weg.length, 2);
  assert.equal(s.store.getExecution(a.id, "ex_a1").status, "cancelled");
  assert.equal(s.unterwegs().length, 0);
  assert.equal(s.lage().laufend.length, 0);
});

console.log("workflow_cancel");
await pruefe("ohne Argumente: nur die Liste, keine Rueckfrage", async () => {
  const s = dienst();
  wartend(s, anlegen(s, "Tagesbericht"), "ex_a1");
  const u = ui("ja");
  const r = await werkzeug(wfTools(s), "workflow_cancel").run({}, u.ctx);
  assert.equal(r.unterwegs.length, 1);
  assert.equal(r.unterwegs[0].status, "wartet auf Firmendaten");
  assert.deepEqual([r.unterwegs[0].firmenFertig, r.unterwegs[0].firmenOffen], [1, 3]);
  assert.equal(u.fragen.length, 0);
  assert.equal(s.unterwegs().length, 1);
});
await pruefe("mit Workflow-Namen: fragt nach und bricht alle Laeufe dieses Workflows ab", async () => {
  const s = dienst();
  const a = anlegen(s, "Tagesbericht");
  wartend(s, a, "ex_a1");
  wartend(s, a, "ex_a2");
  wartend(s, anlegen(s, "Wochenplan"), "ex_b1");
  const u = ui("ja");
  const r = await werkzeug(wfTools(s), "workflow_cancel").run({ workflow: "Tagesbericht" }, u.ctx);
  assert.equal(u.fragen.length, 1);
  assert.match(u.fragen[0].prompt, /2 Läufe abbrechen/);
  assert.equal(r.abgebrochen, 2);
  assert.equal(r.nochUnterwegs, 1);
  assert.match(r.hinweis, /verarbeitung_steuern/);
});
await pruefe("abgelehnte Rueckfrage bricht nichts ab", async () => {
  const s = dienst();
  wartend(s, anlegen(s, "Tagesbericht"), "ex_a1");
  const r = await werkzeug(wfTools(s), "workflow_cancel").run({ alle: true }, ui("nein").ctx);
  assert.equal(r.abgebrochen, 0);
  assert.equal(s.unterwegs().length, 1);
});
await pruefe("unbekannter Lauf und Workflow ohne Laeufe geben eine klare Auskunft", async () => {
  const s = dienst();
  anlegen(s, "Tagesbericht");
  const t = werkzeug(wfTools(s), "workflow_cancel");
  assert.match((await t.run({ executionId: "ex_fehlt" }, ui("ja").ctx)).error, /gibt es nicht/);
  const r = await t.run({ workflow: "Tagesbericht" }, ui("ja").ctx);
  assert.equal(r.abgebrochen, 0);
  assert.match(r.hinweis, /kein Lauf unterwegs/);
});

console.log("verarbeitung_steuern");
await pruefe("Status ohne Rueckfrage; pausieren und fortsetzen mit Rueckfrage", async () => {
  let pausiert = false;
  const t = V.buildVerarbeitungTools({ istPausiert: () => pausiert, setze: (p) => { pausiert = p; } })[0];
  const u = ui("ja");
  assert.deepEqual(await t.run({}, u.ctx), { pausiert: false, geaendert: false });
  assert.equal(u.fragen.length, 0);
  const an = await t.run({ aktion: "pausieren" }, u.ctx);
  assert.deepEqual([an.pausiert, an.geaendert, pausiert], [true, true, true]);
  assert.equal(u.fragen.length, 1);
  // schon pausiert: keine zweite Rueckfrage
  assert.equal((await t.run({ aktion: "pausieren" }, u.ctx)).geaendert, false);
  assert.equal(u.fragen.length, 1);
  const aus = await t.run({ aktion: "fortsetzen" }, u.ctx);
  assert.deepEqual([aus.pausiert, pausiert], [false, false]);
});
await pruefe("abgelehnte Rueckfrage aendert nichts", async () => {
  let pausiert = false;
  const t = V.buildVerarbeitungTools({ istPausiert: () => pausiert, setze: (p) => { pausiert = p; } })[0];
  const r = await t.run({ aktion: "pausieren" }, ui("nein").ctx);
  assert.equal(r.geaendert, false);
  assert.equal(pausiert, false);
});

console.log(fehler ? `\n${fehler} Fehler.` : "\nAlles gruen.");
process.exit(fehler ? 1 : 0);

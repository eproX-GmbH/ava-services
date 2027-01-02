// Workflows als Datei weitergeben: src/main/workflows/datei.ts und der Weg durch den Dienst.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = async (p) => {
  const m = await import(p);
  return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m;
};
const D = await load("../src/main/workflows/datei.ts");
const { WorkflowStore, parseDefinition } = await load("../src/main/workflows/store.ts");
const { WorkflowService } = await load("../src/main/workflows/index.ts");

const fehler = [];
const check = (c, m) => { console.log(`  ${c ? "ok  " : "FAIL"} ${m}`); if (!c) fehler.push(m); };
const wirft = (f, re, m) => { try { f(); check(false, `${m} (kein Fehler)`); } catch (e) { check(re.test(e.message), `${m}: ${e.message.slice(0, 110)}`); } };

const jetzt = new Date().toISOString();
const sub = parseDefinition({
  id: "wf_sub", name: "Firma prüfen", description: "", version: 3, enabled: true, createdAt: jetzt, updatedAt: jetzt, createdBy: "user", origin: { kind: "manual" },
  nodes: [
    { id: "a", name: "Start", type: "trigger", position: [0, 0], parameters: {} },
    { id: "b", name: "Entscheider", type: "tool", position: [200, 0], parameters: { tool: "company_entscheider", args: { companyId: "{{ $json.companyId }}" } } },
  ],
  connections: { Start: { main: [[{ node: "Entscheider", input: 0 }]] } }, variables: {}, trigger: { kind: "manual" },
  settings: { executionOrder: "v1", timeoutMinutes: 60, maxItemsPerRun: 500, autonomy: "inherit", maxMailsPerDay: 20, notifyOnFinish: true, scope: "company" },
});
const haupt = parseDefinition({
  id: "wf_haupt", name: "GGF-Akquise: Radar bis Heute", description: "Sammelt Firmen", version: 7, enabled: true, createdAt: jetzt, updatedAt: jetzt, createdBy: "agent", origin: { kind: "chat", conversationId: "c1" },
  nodes: [
    { id: "1", name: "Start", type: "trigger", position: [0, 0], parameters: {} },
    { id: "2", name: "Radar", type: "tool", position: [200, 0], parameters: { tool: "discovery_candidates", args: { limit: 25 } } },
    { id: "3", name: "Je Firma", type: "subworkflow", position: [400, 0], parameters: { workflowId: "wf_sub" } },
    { id: "4", name: "CRM", type: "tool", position: [600, 0], confirmed: true, parameters: { tool: "mcp_close_lead_anlegen", args: { name: "{{ $json.name }}" } } },
    { id: "5", name: "Bericht", type: "tool", position: [800, 0], confirmed: true, parameters: { tool: "mail_send", args: { to: ["chefin@beispiel.de"], subject: "Bericht", companyId: "HAMBURG_HRB_1" } } },
  ],
  connections: { Start: { main: [[{ node: "Radar", input: 0 }]] }, Radar: { main: [[{ node: "Je Firma", input: 0 }]] }, "Je Firma": { main: [[{ node: "CRM", input: 0 }]] }, CRM: { main: [[{ node: "Bericht", input: 0 }]] } },
  variables: { mindestScore: { label: "Mindest-Score", type: "number", value: 80 } },
  trigger: { kind: "schedule", at: "08:00", weekdays: [1, 2, 3, 4, 5], nachholen: true, companyIds: ["HAMBURG_HRB_1", "HAMBURG_HRB_2"] },
  settings: { executionOrder: "v1", timeoutMinutes: 90, maxItemsPerRun: 500, autonomy: "inherit", maxMailsPerDay: 20, notifyOnFinish: true, scope: "none", autonomous: true },
  pinData: { Radar: [{ json: { geheim: "Testdaten" } }] },
});
const alle = new Map([[haupt.id, haupt], [sub.id, sub]]);

console.log("Export");
const { datei, hinweise } = D.workflowDateiErstellen(haupt, { hole: (id) => alle.get(id) ?? null, avaVersion: "0.1.1039", dienste: [{ slug: "close", name: "Close CRM" }, { slug: "anderer", name: "Anderer" }] });
const text = JSON.stringify(datei, null, 2);
check(datei.format === "ava-workflow" && datei.formatVersion === 1 && datei.workflows.length === 2, "Haupt- und Unter-Workflow in einer Datei");
check(!/wf_haupt|wf_sub|Testdaten|HAMBURG_HRB_2|conversationId|"c1"|confirmed|autonomous|createdBy/.test(text), "ohne ids, Testdaten, Firmenliste, Unterhaltung, Freigaben");
check(datei.workflows[0].trigger.at === "08:00" && datei.workflows[0].trigger.weekdays.length === 5 && datei.workflows[0].trigger.nachholen === true, "Uhrzeit und Wochentage bleiben");
check(datei.workflows[0].nodes[2].parameters.workflowId === "datei:w2", "Unter-Workflow als Verweis in der Datei");
check(datei.dienste?.close === "Close CRM" && !datei.dienste?.anderer, "nur der benutzte Dienst wird genannt");
check(hinweise.some((h) => h.includes("chefin@beispiel.de")), "Hinweis: feste Mailadresse");
check(hinweise.some((h) => /„Bericht“ ist auf eine bestimmte Firma festgelegt/.test(h)), "Hinweis: feste Firma");
check(hinweise.some((h) => /Firmenauswahl im Zeitplan/.test(h)), "Hinweis: Firmenauswahl fehlt");
check(D.workflowDateiname('GGF: "Radar" / Heute?') === "GGF Radar Heute.ava-workflow.json", "Dateiname ohne verbotene Zeichen");
const fehlend = D.workflowDateiErstellen(haupt, { hole: () => null, avaVersion: "x" });
check(fehlend.datei.workflows.length === 1 && fehlend.hinweise.some((h) => h.includes("den es hier nicht mehr gibt")), "fehlender Unter-Workflow wird gemeldet");

console.log("Lesen");
const gelesen = D.workflowDateiLesen(text);
check(gelesen.workflows.every((w) => w.settings.autonomous === false && w.settings.autonomy === "none"), "fragt bei jedem schreibenden Schritt, auch bei „Voll-auto“");
const boese = structuredClone(datei);
Object.assign(boese.workflows[0], { id: "../../boese", enabled: true, pinData: { x: 1 }, sharedFrom: { orgWorkflowId: "o" } });
boese.workflows[0].settings = { ...boese.workflows[0].settings, autonomous: true, autonomy: "mutating" };
boese.workflows[0].nodes[3].confirmed = true;
const b = D.workflowDateiLesen(JSON.stringify(boese));
check(!JSON.stringify(b).includes("boese") && b.workflows[0].settings.autonomous === false && b.workflows[0].settings.autonomy === "none" && b.workflows[0].nodes.every((n) => n.confirmed === undefined), "untergeschobene Freigaben, ids und Vollmacht fallen weg");
const proto = D.workflowDateiLesen(text.replace('"limit": 25', '"limit": 25, "__proto__": { "x": 1 }'));
check(({}).x === undefined && !Object.keys(proto.workflows[0].nodes[1].parameters.args).includes("__proto__"), "__proto__ wird verworfen");
check(D.workflowDateiLesen("\uFEFF" + text).workflows.length === 2, "BOM stoert nicht");
check(D.workflowDateiLesen(JSON.stringify({ name: "Lose", nodes: [{ name: "Start", type: "trigger" }, { name: "A", type: "tool", tool: "radar_activity" }], connections: {} })).workflows[0].nodes[1].position.length === 2, "einzelne Definition ohne Umschlag, Positionen ergaenzt");
wirft(() => D.workflowDateiLesen("kein json"), /keine gültige Workflow-Datei/, "kein JSON");
wirft(() => D.workflowDateiLesen('{"name":"package","version":"1"}'), /keine Workflow-Datei aus AVA/, "fremdes JSON");
wirft(() => D.workflowDateiLesen(JSON.stringify({ ...datei, formatVersion: 2 })), /neueren AVA/, "neueres Format");
wirft(() => D.workflowDateiLesen(" ".repeat(2_000_001)), /zu groß/, "zu gross");
wirft(() => D.workflowDateiLesen(JSON.stringify({ ...datei, workflows: [{ name: "X", nodes: [] }] })), /Schritte fehlen/, "ohne Schritte");
wirft(() => D.workflowDateiLesen(JSON.stringify({ ...datei, workflows: [{ name: "X", nodes: [{ name: "a", type: "gibtsnicht" }] }] })), /X/, "unbekannte Schrittart");
wirft(() => D.workflowDateiLesen(JSON.stringify({ ...datei, workflows: [datei.workflows[0], datei.workflows[0]] })), /doppelt/, "doppelter Schluessel");

console.log("Vorschau");
const v = D.importVorschau(gelesen, { toolExists: (n) => !n.startsWith("mcp_") && n !== "company_entscheider" });
check(v.pausiert && v.weitere[0] === "Firma prüfen", "pausiert, Unter-Workflow genannt");
check(v.schritte.find((s) => s.name === "CRM").schreibt && v.schritte.find((s) => s.name === "Bericht").schreibt && !v.schritte.find((s) => s.name === "Radar").schreibt, "schreibende Schritte markiert");
check(v.voraussetzungen.some((x) => x.includes("Close CRM") && x.includes("„CRM“")), "fehlender Dienst beim Namen genannt");
check(v.voraussetzungen.some((x) => x.includes("company_entscheider")), "fehlende Funktion genannt");
check(v.voraussetzungen.some((x) => x.includes("Idealkundenprofil")), "Radar: eigenes Idealkundenprofil zaehlt");
check(v.angaben.some((x) => x.includes("chefin@beispiel.de")), "feste Mailadresse genannt");
check(v.maengel.length === 0, `keine Maengel (${v.maengel.join("; ")})`);

console.log("Dienst");
const dir = mkdtempSync(join(tmpdir(), "ava-wf-datei-"));
try {
  const store = new WorkflowStore(dir);
  const protokoll = [];
  const mach = (tier) => {
    const s = Object.create(WorkflowService.prototype);
    Object.assign(s, { store, deps: { getTier: () => tier, audit: (e) => protokoll.push(e.action), registry: { get: (n) => (n.startsWith("mcp_") ? null : { name: n }), list: () => [] }, dienste: () => [] } });
    return s;
  };
  const svc = mach(null);
  const r1 = svc.importieren(text, { createdBy: "user" });
  check(r1.angelegt.length === 2 && store.list().length === 2, "beide Workflows angelegt");
  const w = store.get(r1.workflow.id);
  check(w.id !== haupt.id && /^wf_[0-9a-f-]+$/.test(w.id) && w.enabled === false && w.origin.kind === "import", "neue id, pausiert, Herkunft Import");
  check(w.trigger.kind === "schedule" && w.trigger.at === "08:00" && !w.trigger.companyIds?.length, "Zeitplan uebernommen, ohne Firmenliste");
  check(w.nodes.every((n) => !n.confirmed) && !w.settings.autonomous, "nichts freigegeben");
  const ziel = w.nodes.find((n) => n.type === "subworkflow").parameters.workflowId;
  check(store.get(ziel)?.name === "Firma prüfen" && store.get(ziel).enabled === true, "Verweis zeigt auf den neuen Unter-Workflow");
  const r2 = svc.importieren(text, { createdBy: "user" });
  check(r2.workflow.name === "GGF-Akquise: Radar bis Heute (2)", "zweiter Import bekommt einen eigenen Namen");
  const wieder = svc.exportieren(r1.workflow.id);
  const a = JSON.parse(wieder.text), o = JSON.parse(text);
  check(JSON.stringify(a.workflows.map((x) => [x.nodes, x.connections, x.trigger, x.variables])) === JSON.stringify(o.workflows.map((x) => [x.nodes, x.connections, x.trigger, x.variables])), "Export nach Import ergibt denselben Ablauf");
  const vorher = store.list().length;
  wirft(() => mach("free").importieren(text, { createdBy: "user" }), /erlaubt/, "Plan-Grenze");
  check(store.list().length === vorher, "bei Plan-Grenze nichts halb angelegt");
  const kaputt = mach(null);
  let n = 0;
  const echt = kaputt.save.bind(kaputt);
  kaputt.save = (...x) => { if (++n === 2) throw new Error("Platte voll"); return echt(...x); };
  wirft(() => kaputt.importieren(text, { createdBy: "user" }), /Platte voll/, "Abbruch mitten im Import");
  check(store.list().length === vorher, "nach Abbruch bleibt nichts uebrig");
  check(protokoll.includes("workflow.import") && protokoll.includes("workflow.export"), "Export und Import im Protokoll");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (fehler.length) { console.error(`\n${fehler.length} Fehler`); process.exit(1); }
console.log("\nalle Tests ok");

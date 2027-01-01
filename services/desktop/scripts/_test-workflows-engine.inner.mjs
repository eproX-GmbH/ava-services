// v0.1.601 — End-to-End-Test der Workflow-Engine mit Stub-Tools (ohne Electron):
// Radar-Import-Vorlage (Prime + Sub) und alle Logik-Nodes laufen wirklich durch.
const load = async (p) => { const m = await import(p); return m.default && typeof m.default === "object" && Object.keys(m.default).length > 0 ? m.default : m; };
const { WorkflowRunner } = await load("../src/main/workflows/runner.ts");
const { WORKFLOW_TEMPLATES, templateToDefinition } = await load("../src/main/workflows/templates.ts");
const { DEFAULT_WORKFLOW_SETTINGS } = await load("../src/shared/workflow-types.ts");

const calls = [];
const tool = (name, run, parse) => ({
  name, description: name, parameters: { type: "object", properties: {} },
  parseArgs: (raw) => { if (parse) parse(raw); return raw; },
  run: async (args, ctx) => { calls.push({ name, args }); return run(args, ctx); },
  preview: () => name,
});
const TX = "tx_0123456789abcdef";
const tools = new Map([
  // Wie list.ts sie liefert (Umsetzungskatalog B6): bereitsInAva = inMeinerListe; registerZugeordnet
  // ist etwas anderes. Alpha ist im Register gefunden, aber noch nicht in Meine Firmen: ein neuer Treffer.
  ["discovery_candidates", tool("discovery_candidates", () => ({ rows: [
    { discoveryId: "disc_aaaa", name: "Alpha GmbH", matchScore: 95, bereitsInAva: false, inMeinerListe: false, registerZugeordnet: true },
    { discoveryId: "disc_bbbb", name: "Beta AG", matchScore: 70, bereitsInAva: false, inMeinerListe: false, registerZugeordnet: false },
    { discoveryId: "disc_cccc", name: "Gamma KG", matchScore: 85, bereitsInAva: true, inMeinerListe: true, registerZugeordnet: true },
  ] }))],
  ["discovery_decide", tool("discovery_decide", (a) => (a.beste ? { gewuenscht: a.beste.anzahl, importiert: 2, transactionId: TX, uebernommeneFirmen: [{ companyId: "c1" }, { companyId: "c2" }], uebersprungen: [], hinweise: [] } : { entschieden: a.decisions.length, importiert: a.decisions.length, ignoriert: 0, transactionId: TX, ohneOrt: [], unbekannt: [] }),
    (raw) => { if (raw?.beste) return; if (!Array.isArray(raw?.decisions) || raw.decisions.length < 1) throw new Error("invalid args: decisions is a required field"); })],
  ["transaction_entities", tool("transaction_entities", (a) => ({ items: [{ companyId: "c1", state: "completed", name: "Beta AG" }, { companyId: "c2", state: "failed" }] }),
    (raw) => { if (typeof raw?.transactionId !== "string" || !raw.transactionId) throw new Error("invalid args: transactionId is a required field"); })],
  ["telegram_send_message", tool("telegram_send_message", () => ({ ok: true }), (raw) => { if (!raw?.text) throw new Error("invalid args: text is a required field"); })],
  ["company_get", tool("company_get", (a) => ({ id: a.companyId, name: a.companyId === "c1" ? "Beta AG" : `Firma ${a.companyId}`, city: "Herford" }))],
]);
const registry = { get: (n) => tools.get(n), list: () => [...tools.values()] };

const executions = new Map();
const store = {
  saveExecution: (e) => executions.set(e.id, structuredClone(e)),
  getState: () => ({ processedKeys: {}, mailsToday: { day: "", count: 0 }, scopeRuns: {} }),
  saveState: () => {}, pruneExecutions: () => {}, listApprovals: () => [], saveApproval: () => {}, getApproval: () => null,
};
// Stub-Modell: antwortet auf Platzhalter-Anfragen und KI-Nodes mit JSON.
const llmPrompts = [];
const providers = {
  getStatus: () => ({ ready: true }),
  getProducerModelOverride: () => undefined,
  streamChat: async function* ({ messages }) {
    const user = messages.map((m) => m.content).join("\n");
    llmPrompts.push(user);
    const antwort = /Platzhalter|placeholder/i.test(user) && /kassenbestand/.test(user)
      ? JSON.stringify({ kassenbestand: "1,2 Mio. EUR", ansprechpartner_vertrieb: null })
      : JSON.stringify({ text: "KI-Text zu " + (user.match(/zu ([^\n:]+)/)?.[1] ?? "?"), body: "ok" });
    yield { contentDelta: antwort };
    yield { done: true };
  },
};
const defs = new Map();
const frames = [];
const runner = new WorkflowRunner({
  registry, store, providers,
  getAutonomyLevel: () => "mutating",
  emit: (f) => frames.push(f),
  audit: () => {},
  getDefinition: (id) => defs.get(id) ?? null,
  gatewayRequest: async (path) => {
    const cell = (state, errorMessage) => ({ state, errorCount: state === "failed" ? 1 : 0, ...(errorMessage ? { errorMessage } : {}) });
    if (path.includes(`/transactions/${TX}/pipeline`)) return {
      transactionId: TX, totalCompanies: 2, stages: ["masterData", "structuredContent", "companyPublication", "website", "companyProfile", "companyContact", "companyEvaluation"], unavailableStages: [],
      rows: [
        // c1: Handelsregister/Jahresabschluss gescheitert, Profil aber fertig → zaehlt als fertig
        { companyId: "c1", cells: { masterData: cell("completed"), structuredContent: cell("failed", "Zeitueberschreitung: Quelle nicht erreichbar"), companyPublication: cell("failed", "Zeitueberschreitung"), website: cell("completed"), companyProfile: cell("completed"), companyContact: cell("completed"), companyEvaluation: cell("completed") } },
        // c2: Profil fehlgeschlagen
        { companyId: "c2", cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("completed"), website: cell("failed", "404"), companyProfile: cell("failed", "kein Inhalt"), companyContact: cell("skipped"), companyEvaluation: cell("skipped") } },
      ],
    };
    if (path.includes(`/transactions/tx_stream/pipeline`)) return globalThis.__streamPipeline;
    // Trockenlauf bis zum Ende: Liste der eigenen Vorgaenge und deren Stand (nur wenn ein Test sie setzt).
    if (path.startsWith("/v1/transactions?") && globalThis.__vorgaenge) return { items: globalThis.__vorgaenge.map((v) => ({ id: v.transactionId })) };
    const probe = (globalThis.__vorgaenge ?? []).find((v) => path.includes(`/transactions/${v.transactionId}/pipeline`));
    if (probe) return probe;
    if (path.includes(`/transactions/tx_publikation_offen/pipeline`)) return {
      transactionId: "tx_publikation_offen", totalCompanies: 1, stages: [], unavailableStages: [],
      rows: [{ companyId: "c1", cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("pending"), website: cell("completed"), companyProfile: cell("completed"), companyContact: cell("completed"), companyEvaluation: cell("pending") } }],
    };
    throw new Error(`gateway 400 (${path})`);
  },
  notify: () => {},
});

let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log("  FAIL", msg); } else console.log("  ok", msg); };
const mkDef = (id, partial) => ({ id, version: 1, enabled: true, createdAt: "2026-01-01", updatedAt: "2026-01-01", ...partial, settings: { ...DEFAULT_WORKFLOW_SETTINGS, ...(partial.settings ?? {}) } });

console.log("Vorlage: Radar-Import-Bericht (Prime + Sub)");
{
  const sub = mkDef("wf_sub", templateToDefinition(WORKFLOW_TEMPLATES.find((t) => t.id === "firmen-kurzprofil-telegram")));
  const prime = mkDef("wf_prime", templateToDefinition(WORKFLOW_TEMPLATES.find((t) => t.id === "radar-import-bericht"), "wf_sub"));
  // Schreib-Nodes freigeben wie im Nutzer-Test
  for (const n of prime.nodes) if (n.type === "tool") n.confirmed = true;
  for (const n of sub.nodes) if (n.type === "tool") n.confirmed = true;
  // KI-Node im Sub durch Felder-setzen ersetzen (kein Modell im Test)
  const ai = sub.nodes.find((n) => n.type === "ai");
  ai.type = "transform"; ai.parameters = { fields: { text: "Kurz: {{ $company.name ?? $json.name }}" } };
  defs.set("wf_sub", sub); defs.set("wf_prime", prime);
  const ex = await runner.run(prime, { trigger: "manual" });
  check(ex.status === "success", `Lauf-Status: ${ex.status} ${ex.error ?? ""}`);
  const runs = Object.fromEntries(Object.entries(ex.nodeRuns).map(([k, v]) => [k, v.at(-1)]));
  const decide = calls.find((c) => c.name === "discovery_decide");
  check(Number(decide?.args.beste?.anzahl) === 10 && Number(decide?.args.beste?.mindestScore) === 80, `die besten 10 ab 80 Punkten in einem Schritt: ${JSON.stringify(decide?.args)}`);
  check(runs["Auf Verarbeitung warten"]?.outputItems?.[0] === 2, `Warten liefert ein Item je Firma (2): ${JSON.stringify(runs["Auf Verarbeitung warten"]?.outputItems)}`);
  check(runs["Nur fertige"]?.outputItems?.[0] === 1, `Nur fertige (Profil completed trotz Teilfehler): 1 von 2: ${JSON.stringify(runs["Nur fertige"]?.outputItems)}`);
  const tg = calls.filter((c) => c.name === "telegram_send_message");
  check(tg.length === 1 && /Beta AG/.test(tg[0].args.text), `Sub-Workflow je fertiger Firma → 1 Telegram mit Firmenname: ${JSON.stringify(tg.map((t) => t.args.text))}`);
  check(runs["Auf Verarbeitung warten"]?.error == null, `Warten-Node ohne Fehler: ${runs["Auf Verarbeitung warten"]?.error ?? "-"}`);
}

console.log("Trockenlauf derselben Vorlage");
{
  calls.length = 0;
  const prime = defs.get("wf_prime");
  const ex = await runner.run(prime, { trigger: "test", dryRun: true });
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  check(!calls.some((c) => c.name === "discovery_decide" || c.name === "telegram_send_message"), `Schreib-Tools im Trockenlauf nicht aufgerufen: ${calls.map((c) => c.name).join(",")}`);
}

console.log("Alle Logik-Nodes");
{
  const kette = (names) => { const c = {}; for (let i = 0; i < names.length - 1; i++) c[names[i]] = { main: [[{ node: names[i + 1], index: 0 }]] }; return c; };
  const nodes = [
    { name: "Start", type: "trigger", parameters: {} },
    { name: "Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: {} } },
    { name: "Felder", type: "transform", parameters: { fields: { scoreText: "{{ $json.matchScore + ' Punkte' }}", hoch: "{{ $json.matchScore >= 80 }}" } } },
    { name: "Wenn", type: "if", parameters: { condition: "{{ $json.hoch }}" } },
    { name: "Verzweigung", type: "switch", parameters: { value: "{{ $json.name.split(' ')[1] }}", cases: [{ label: "GmbH", match: "GmbH" }, { label: "AG", match: "AG" }] } },
    { name: "Schleife", type: "loop", parameters: { batchSize: 1 } },
    { name: "Warten kurz", type: "wait", parameters: { minutes: 0 } },
    { name: "Zusammen", type: "merge", parameters: { mode: "append" } },
    { name: "Ende", type: "transform", parameters: { fields: { fertig: "{{ true }}" } } },
  ];
  const connections = {
    Start: { main: [[{ node: "Kandidaten", index: 0 }]] },
    Kandidaten: { main: [[{ node: "Felder", index: 0 }]] },
    Felder: { main: [[{ node: "Wenn", index: 0 }]] },
    Wenn: { main: [[{ node: "Verzweigung", index: 0 }], [{ node: "Zusammen", index: 1 }]] },
    Verzweigung: { main: [[{ node: "Schleife", index: 0 }], [{ node: "Schleife", index: 0 }], [{ node: "Schleife", index: 0 }]] },
    Schleife: { main: [[{ node: "Warten kurz", index: 0 }], [{ node: "Zusammen", index: 0 }]] },
    "Warten kurz": { main: [[{ node: "Schleife", index: 0 }]] },
    Zusammen: { main: [[{ node: "Ende", index: 0 }]] },
  };
  const def = mkDef("wf_logic", { name: "Logik", description: "", nodes: nodes.map((n, i) => ({ id: `n${i}`, position: [i * 200, 0], ...n })), connections, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex = await runner.run(def, { trigger: "manual" });
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  const runs = Object.fromEntries(Object.entries(ex.nodeRuns).map(([k, v]) => [k, v.at(-1)]));
  for (const n of ["Felder", "Wenn", "Verzweigung", "Schleife", "Warten kurz", "Zusammen", "Ende"]) check(runs[n] && !runs[n].error, `Node ${n}: ${runs[n]?.error ?? "ok"} out=${JSON.stringify(runs[n]?.outputItems)}`);
  check(runs["Ende"]?.outputItems?.[0] === 3, `Ende erhaelt alle 3 Items (2 ueber Schleife, 1 ueber sonst-Zweig): ${JSON.stringify(runs["Ende"]?.outputItems)}`);
}

console.log("Umformen einmal fuer alle Items (Auswahl aus der ganzen Liste)");
{
  // Nachbau des Workflows „Tägliche Vertriebschancen“: Kandidaten lesen, EINMAL die besten
  // auswaehlen, pruefen, aufnehmen. Der Aufnahme-Schritt darf genau einmal laufen.
  const auswahl = "{{ $input.all().map(i => i.json).filter(k => k.discoveryId && !k.bereitsInAva && (k.matchScore ?? 0) >= 70).sort((a,b) => b.matchScore-a.matchScore).filter((k, index, liste) => liste[0].matchScore < 90 || k.matchScore >= 90).slice(0,4).map(k => ({ discoveryId: k.discoveryId, name: k.name, score: k.matchScore })) }}";
  const nodes = [
    { name: "Start", type: "trigger", parameters: {} },
    { name: "Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: {} } },
    { name: "Auswahl", type: "transform", mode: "allItems", parameters: { fields: { kandidaten: auswahl }, keepOnly: true } },
    { name: "Gibt es welche", type: "filter", parameters: { condition: "{{ ($json.kandidaten ?? []).length > 0 }}" } },
    { name: "Aufnehmen", type: "tool", confirmed: true, parameters: { tool: "discovery_decide", args: { decisions: "{{ $json.kandidaten.map(k => ({ discoveryId: k.discoveryId, decision: 'imported' })) }}" } } },
  ];
  const connections = { Start: { main: [[{ node: "Kandidaten", index: 0 }]] }, Kandidaten: { main: [[{ node: "Auswahl", index: 0 }]] }, Auswahl: { main: [[{ node: "Gibt es welche", index: 0 }]] }, "Gibt es welche": { main: [[{ node: "Aufnehmen", index: 0 }]] } };
  const def = mkDef("wf_auswahl", { name: "Auswahl", description: "", nodes: nodes.map((n, i) => ({ id: `n${i}`, position: [i * 200, 0], ...n })), connections, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const vorher = calls.filter((c) => c.name === "discovery_decide").length;
  const ex = await runner.run(def, { trigger: "manual" });
  const runs = Object.fromEntries(Object.entries(ex.nodeRuns).map(([k, v]) => [k, v.at(-1)]));
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  check(runs["Kandidaten"]?.outputItems?.[0] === 3 && runs["Auswahl"]?.outputItems?.[0] === 1, `Auswahl liefert EIN Item aus 3 Kandidaten: ${JSON.stringify(runs["Auswahl"]?.outputItems)}`);
  const aufrufe = calls.filter((c) => c.name === "discovery_decide").slice(vorher);
  check(aufrufe.length === 1, `Aufnahme laeuft genau einmal: ${aufrufe.length}`);
  check(JSON.stringify(aufrufe[0]?.args.decisions) === JSON.stringify([{ discoveryId: "disc_aaaa", decision: "imported" }]), `nur der Kandidat ab 90, der noch nicht im Bestand ist: ${JSON.stringify(aufrufe[0]?.args.decisions)}`);
  // Ohne den Modus bleibt es beim Umformen je Item (bestehendes Verhalten).
  const jeItem = structuredClone(def);
  jeItem.id = "wf_auswahl_je_item";
  delete jeItem.nodes[2].mode;
  jeItem.nodes[2].parameters = { fields: { hoch: "{{ $json.matchScore >= 80 }}" } };
  jeItem.connections = { Start: connections.Start, Kandidaten: connections.Kandidaten };
  const ex2 = await runner.run(jeItem, { trigger: "manual" });
  check(ex2.nodeRuns["Auswahl"]?.at(-1)?.outputItems?.[0] === 3, `ohne Modus weiter je Item: ${JSON.stringify(ex2.nodeRuns["Auswahl"]?.at(-1)?.outputItems)}`);
}

console.log("Stop-Node und Fehlerpfad");
{
  const def = mkDef("wf_stop", { name: "Stop", description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Abbruch", type: "stop", parameters: { message: "Gewollt: {{ $run.workflowName }}" } },
  ], connections: { Start: { main: [[{ node: "Abbruch", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex = await runner.run(def, { trigger: "manual" });
  check(ex.status === "error" && /Gewollt: Stop/.test(ex.error ?? ""), `Stop bricht mit aufgeloester Meldung ab: ${ex.error}`);
}

console.log("Abbrechen auf einem Zweig, der nicht dran ist (Umsetzungskatalog B5, PM-2026-0069)");
{
  // Nachbau von „Kein Teilimport“: Ein if prueft, ob genug Kandidaten da sind; nur der
  // Sonst-Zweig fuehrt zum Abbruch. Dort haengen zusaetzlich ein langes Warten und ein
  // Sub-Workflow „einmal fuer alle“, die ohne Eingabe ebenfalls nicht laufen duerfen.
  const mk = (id, schwelle, mitWarten) => mkDef(id, { name: id, description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: {} } },
    { id: "n2", position: [400, 0], name: "Zaehlen", type: "transform", mode: "allItems", parameters: { keepOnly: true, fields: { anzahl: "{{ $input.all().length }}" } } },
    { id: "n3", position: [600, 0], name: "Genug", type: "if", parameters: { condition: `{{ $json.anzahl >= ${schwelle} }}` } },
    { id: "n4", position: [800, 0], name: "Weiter", type: "transform", parameters: { fields: { ok: "{{ true }}" } } },
    ...(mitWarten
      ? [
          { id: "n5", position: [800, 200], name: "Lange warten", type: "wait", parameters: { minutes: 10080 } },
          { id: "n6", position: [800, 400], name: "Sammel-Sub", type: "subworkflow", mode: "allItems", parameters: { workflowId: "wf_gibt_es_nicht" } },
        ]
      : []),
    { id: "n7", position: [1000, 200], name: "Kein Teilimport", type: "stop", parameters: { message: "Unterdeckung: nur {{ $json.anzahl }} Kandidaten" } },
  ], connections: {
    Start: { main: [[{ node: "Kandidaten", index: 0 }]] },
    Kandidaten: { main: [[{ node: "Zaehlen", index: 0 }]] },
    Zaehlen: { main: [[{ node: "Genug", index: 0 }]] },
    Genug: { main: [[{ node: "Weiter", index: 0 }], mitWarten ? [{ node: "Lange warten", index: 0 }, { node: "Sammel-Sub", index: 0 }] : [{ node: "Kein Teilimport", index: 0 }]] },
    ...(mitWarten ? { "Lange warten": { main: [[{ node: "Kein Teilimport", index: 0 }]] } } : {}),
  }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  // Haengt der Warten-Schritt trotz leerer Eingabe, endet der Test nach 5 s mit einem Fehler statt nach 7 Tagen.
  const mitFrist = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("Zeitueberschreitung: Lauf haengt")), 5000))]);
  const gut = await mitFrist(runner.run(mk("wf_b5_gut", 2, true), { trigger: "manual" })).catch((e) => ({ status: "haengt", error: e.message, nodeRuns: {} }));
  const r = (ex, n) => ex.nodeRuns[n]?.at(-1);
  check(gut.status === "success", `genug Kandidaten, Sonst-Zweig leer: Lauf endet erfolgreich: ${gut.status} ${gut.error ?? ""}`);
  check(r(gut, "Weiter")?.outputItems?.[0] === 1, `Ja-Zweig lief: ${JSON.stringify(r(gut, "Weiter")?.outputItems)}`);
  check(r(gut, "Kein Teilimport")?.inputItems === 0 && /nicht ausgelöst/.test((r(gut, "Kein Teilimport")?.hinweise ?? []).join(" ")), `Abbruch ohne Eingabe uebersprungen, mit Hinweis: ${JSON.stringify(r(gut, "Kein Teilimport")?.hinweise)}`);
  check(/Keine Eingabe-Items/.test((r(gut, "Lange warten")?.hinweise ?? []).join(" ")), `langes Warten ohne Eingabe uebersprungen: ${JSON.stringify(r(gut, "Lange warten")?.hinweise)}`);
  check(r(gut, "Sammel-Sub")?.status === "success" && /Keine Eingabe-Items/.test((r(gut, "Sammel-Sub")?.hinweise ?? []).join(" ")), `Sub-Workflow „einmal fuer alle“ ohne Eingabe nicht gestartet: ${r(gut, "Sammel-Sub")?.status} ${r(gut, "Sammel-Sub")?.error ?? ""}`);
  check(!/Kein Teilimport/.test(gut.summary ?? "") || !/aussortiert/.test(gut.summary ?? ""), `Zusammenfassung ohne falsche Engstelle: ${gut.summary}`);
  // Echte Unterdeckung: der Eintrag kommt beim Abbruch an, der Lauf endet mit der Meldung.
  const knapp = await mitFrist(runner.run(mk("wf_b5_knapp", 5, false), { trigger: "manual" })).catch((e) => ({ status: "haengt", error: e.message }));
  check(knapp.status === "error" && /Unterdeckung: nur 3 Kandidaten/.test(knapp.error ?? ""), `echte Unterdeckung bricht mit der Meldung ab: ${knapp.status} ${knapp.error ?? ""}`);
}

console.log("KI-Node, Platzhalter und Firmen-Kontext");
{
  calls.length = 0;
  const def = mkDef("wf_ai", { name: "KI", description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Kurz", type: "ai", mode: "allItems", parameters: { prompt: "Kurzuebersicht zu {{ $company.name }}: Kasse $kassenbestand ?? \"kein Kassenbestand\", Vertrieb $ansprechpartner_vertrieb ?? \"niemand bekannt\"", outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } },
    { id: "n2", position: [400, 0], name: "Senden", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "{{ $json.text }}" } } },
  ], connections: { Start: { main: [[{ node: "Kurz", index: 0 }]] }, Kurz: { main: [[{ node: "Senden", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "company" } });
  let ohneFirma = null;
  try { await runner.run(def, { trigger: "manual" }); } catch (e) { ohneFirma = e.message; }
  check(/braucht eine Firma/.test(ohneFirma ?? ""), `Firmen-Workflow ohne Firma wird abgewiesen: ${ohneFirma}`);
  const ex = await runner.run(def, { trigger: "manual", company: { companyId: "c1" } });
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  check(ex.contextQuellen?.includes("company_get"), `Firmen-Kontext geladen aus: ${JSON.stringify(ex.contextQuellen)}`);
  const aiPrompt = llmPrompts.find((p) => /Kurzuebersicht zu/.test(p)) ?? "";
  check(/Kurzuebersicht zu Beta AG/.test(aiPrompt), `$company.name im KI-Prompt aufgeloest: ${aiPrompt.slice(-160)}`);
  check(/1,2 Mio\. EUR/.test(aiPrompt) && /niemand bekannt/.test(aiPrompt) && !/\$kassenbestand/.test(aiPrompt), `Platzhalter befuellt (Wert + Fallback): ${aiPrompt.slice(-160)}`);
  const tg = calls.find((c) => c.name === "telegram_send_message");
  check(tg && /KI-Text/.test(tg.args.text), `KI-Ausgabe erreicht den naechsten Node: ${tg?.args.text}`);
}

console.log("PM-2026-0067: Firmenkennung je Item, KI-Schritt einmal fuer alle");
{
  calls.length = 0;
  const def = mkDef("wf_pm67", { name: "PM67", description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Belege lesen", type: "tool", parameters: { tool: "company_get", args: { companyId: "{{ $json.companyId }}" } } },
    { id: "n2", position: [400, 0], name: "Tagesbericht", type: "ai", mode: "allItems", parameters: { prompt: "Bericht zu {{ $input.all().map(i => i.json.companyId).join(', ') }}", outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } },
  ], connections: { Start: { main: [[{ node: "Belege lesen", index: 0 }]] }, "Belege lesen": { main: [[{ node: "Tagesbericht", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex = await runner.run(def, { trigger: "manual", inputItems: [{ json: { companyId: "c1" } }, { json: { companyId: "c2" } }, { json: { companyId: "c3" } }] });
  const belege = ex.nodeRuns["Belege lesen"]?.at(-1)?.output?.[0] ?? [];
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  check(belege.length === 3 && belege.every((b, i) => b.json.companyId === `c${i + 1}`), `Firmenkennung bleibt am Ergebnis: ${JSON.stringify(belege.map((b) => b.json.companyId))}`);
  check(ex.nodeRuns["Tagesbericht"]?.at(-1)?.outputItems?.[0] === 1, `KI-Schritt „einmal für alle“ liefert genau einen Bericht: ${JSON.stringify(ex.nodeRuns["Tagesbericht"]?.at(-1)?.outputItems)}`);
  check(llmPrompts.some((p) => /Bericht zu c1, c2, c3/.test(p)), "der eine Aufruf sieht alle drei Firmen");
}

console.log("Fehlerpfade: kein Import, Tool-Fehler, Freigabe im Trockenlauf");
{
  tools.set("discovery_decide_leer", tool("discovery_decide_leer", () => ({ entschieden: 1, importiert: 0, ignoriert: 0, transactionId: null, ohneOrt: ["Alpha GmbH"], unbekannt: [] })));
  tools.set("kaputt_tool", tool("kaputt_tool", () => ({ error: "Import fehlgeschlagen — Entscheidungen NICHT gespeichert: 503" })));
  const mk = (id, toolName, extra = []) => mkDef(id, { name: id, description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Schritt", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: toolName, args: {} } },
    ...extra,
  ], connections: { Start: { main: [[{ node: "Schritt", index: 0 }]] }, ...(extra.length ? { Schritt: { main: [[{ node: extra[0].name, index: 0 }]] } } : {}) }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const w = { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", maxHours: 1 } };
  const ex1 = await runner.run(mk("wf_leer", "discovery_decide_leer", [w]), { trigger: "manual" });
  check(ex1.status === "error" && /kein Vorgang vorhanden/.test(ex1.error ?? "") && /Alpha GmbH/.test(ex1.error ?? ""), `Import ohne Firmen → klare Meldung mit Ursache: ${ex1.error}`);
  tools.set("discovery_decide_vorrat", tool("discovery_decide_vorrat", () => ({ gewuenscht: 5, importiert: 0, transactionId: null, uebernommeneFirmen: [], uebersprungen: [], vorratErschoepft: true, hinweis: "0 von 5 übernommen." })));
  const ex1v = await runner.run(mk("wf_vorrat", "discovery_decide_vorrat", [w]), { trigger: "manual" });
  check(ex1v.status === "success" && /0 von 5/.test((ex1v.nodeRuns["Warten"]?.at(-1)?.hinweise ?? []).join(" ")), `Radar hat keinen passenden Treffer mehr → Lauf endet ohne Fehler, mit Hinweis: ${ex1v.status}`);
  check(ex1v.ziel?.gewuenscht === 5 && ex1v.ziel?.erreicht === 0 && /^0 von 5 übernommen · /.test(ex1v.summary ?? "") && !/hat nichts geliefert/.test(ex1v.summary ?? ""), `„0 von 5“ steht vorn im Ergebnis (PM-2026-0114): ${ex1v.summary}`);
  const { zielVerfehltText } = await import("../src/shared/workflow-types.ts").then((m) => m.default ?? m);
  check(zielVerfehltText("success", ex1v.ziel) === "0 von 5 übernommen" && zielVerfehltText("success", { gewuenscht: 5, erreicht: 5 }) === null && zielVerfehltText("error", ex1v.ziel) === null && zielVerfehltText("success", undefined) === null, "nur ein Lauf unter der bestellten Zahl ist nicht einfach „erfolgreich“");
  const ex1d = await runner.run(mk("wf_leer2", "discovery_decide_leer", [w]), { trigger: "test", dryRun: true });
  check(ex1d.status === "success" && /Trockenlauf endet hier/.test(ex1d.nodeRuns["Warten"]?.at(-1)?.error ?? ""), `Trockenlauf endet sauber am Warten-Node: ${ex1d.status} / ${ex1d.nodeRuns["Warten"]?.at(-1)?.error}`);
  const ex2 = await runner.run(mk("wf_err", "kaputt_tool"), { trigger: "manual" });
  check(ex2.status === "error" && /503/.test(ex2.error ?? ""), `Tool-Ergebnis mit error → Node-Fehler: ${ex2.error}`);
  const h = { id: "n2", position: [400, 0], name: "Freigabe", type: "human", parameters: { prompt: "{{ $input.count }} Items freigeben?" } };
  const ex3 = await runner.run(mk("wf_human", "discovery_candidates", [h]), { trigger: "test", dryRun: true });
  check(ex3.status === "success" && ex3.nodeRuns["Freigabe"]?.at(-1)?.outputItems?.[0] === 3, `Freigabe-Node im Trockenlauf reicht Items durch: ${ex3.status} ${JSON.stringify(ex3.nodeRuns["Freigabe"]?.at(-1)?.outputItems)}`);
}

console.log("Trockenlauf bis zum Ende: Stellvertreter-Firmen am Warten-Schritt");
{
  const cell = (state) => ({ state, errorCount: 0 });
  const zeile = (id, profil, kontakt = "completed") => ({ companyId: id, cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("completed"), website: cell("completed"), companyProfile: cell(profil), companyContact: cell(kontakt), companyEmail: cell("completed") } });
  const nodes = (decideTool, schwelle) => [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: {} } },
    { id: "n2", position: [400, 0], name: "Auswahl", type: "filter", parameters: { condition: `{{ $json.matchScore >= ${schwelle} }}` } },
    { id: "n3", position: [600, 0], name: "Aufnehmen", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: decideTool, args: { decisions: "{{ $input.all().map(i => ({ discoveryId: i.json.discoveryId, decision: 'imported' })) }}" } } },
    { id: "n4", position: [800, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", sammeln: true } },
    { id: "n5", position: [1000, 0], name: "Firma lesen", type: "tool", parameters: { tool: "company_get", args: { companyId: "{{ $json.companyId }}" } } },
    { id: "n6", position: [1200, 0], name: "Bericht", type: "transform", mode: "allItems", parameters: { keepOnly: true, fields: { text: "{{ $input.all().map(i => i.json.name).join(' und ') }}" } } },
    { id: "n7", position: [1400, 0], name: "Senden", type: "tool", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "Chancen: {{ $json.text }}" } } },
  ];
  const conn = { Start: { main: [[{ node: "Kandidaten", index: 0 }]] }, Kandidaten: { main: [[{ node: "Auswahl", index: 0 }]] }, Auswahl: { main: [[{ node: "Aufnehmen", index: 0 }]] }, Aufnehmen: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Firma lesen", index: 0 }]] }, "Firma lesen": { main: [[{ node: "Bericht", index: 0 }]] }, Bericht: { main: [[{ node: "Senden", index: 0 }]] } };
  const mk = (id, schwelle) => mkDef(id, { name: id, description: "", nodes: nodes("discovery_decide", schwelle), connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  // Juengster Vorgang noch ohne fertige Firma, der zweite hat drei (eine mit gescheitertem Profil).
  globalThis.__vorgaenge = [
    { transactionId: "tx_probe_neu1", totalCompanies: 1, stages: [], unavailableStages: [], rows: [zeile("n1", "pending")] },
    { transactionId: "tx_probe_alt1", totalCompanies: 4, stages: [], unavailableStages: [], rows: [zeile("p_kaputt", "failed"), zeile("p1", "completed"), zeile("p2", "completed"), zeile("p3", "completed")] },
  ];
  calls.length = 0;
  const ex = await runner.run(mk("wf_probe", 70), { trigger: "test", dryRun: true });
  const letzter = (n) => ex.nodeRuns[n]?.at(-1);
  check(ex.status === "success", `Trockenlauf laeuft durch: ${ex.status} ${ex.error ?? ""}`);
  check(!calls.some((c) => c.name === "discovery_decide" || c.name === "telegram_send_message"), `nichts geschrieben: ${calls.map((c) => c.name).join(",")}`);
  const w = letzter("Warten");
  check(w?.outputItems?.[0] === 2 && !w.error, `Warten gibt zwei Stellvertreter weiter: ${JSON.stringify(w?.outputItems)} ${w?.error ?? ""}`);
  check(JSON.stringify(w?.output?.[0]?.map((i) => [i.json.companyId, i.json.stellvertreter])) === JSON.stringify([["p1", true], ["p2", true]]), `fertige Firmen aus dem juengsten Vorgang, der welche hat; gescheitertes Profil nicht: ${JSON.stringify(w?.output?.[0]?.map((i) => i.json.companyId))}`);
  check(/Stellvertreter/.test((w?.hinweise ?? []).join(" ")) && /p1, p2/.test((w?.hinweise ?? []).join(" ")), `Hinweis nennt die Stellvertreter: ${JSON.stringify(w?.hinweise)}`);
  check([...new Set(calls.filter((c) => c.name === "company_get").map((c) => c.args.companyId))].join(",") === "p1,p2", `Lese-Schritt danach lief echt, nur fuer die Stellvertreter: ${calls.filter((c) => c.name === "company_get").map((c) => c.args.companyId)}`);
  const senden = letzter("Senden")?.output?.[0]?.[0]?.json;
  check(senden?.dryRun === true && senden.args?.text === "Chancen: Firma p1 und Firma p2", `Versand nur als Vorschau, mit dem fertigen Text: ${JSON.stringify(senden)}`);
  check(/Stellvertreter-Firmen \(p1, p2\)/.test(ex.summary ?? ""), `Zusammenfassung weist den Stellvertreter-Lauf aus: ${ex.summary}`);
  // Die vorigen Schritte liefern nichts (Schwelle zu hoch): der Rest wird trotzdem getestet.
  calls.length = 0;
  const leer = await runner.run(mk("wf_probe_leer", 999), { trigger: "test", dryRun: true });
  const wl = leer.nodeRuns["Warten"]?.at(-1);
  check(leer.nodeRuns["Auswahl"]?.at(-1)?.outputItems?.[0] === 0 && wl?.outputItems?.[0] === 2, `ohne Kandidaten geht der Test trotzdem weiter: ${JSON.stringify(wl?.outputItems)}`);
  check(/nichts geliefert/.test((wl?.hinweise ?? []).join(" ")), `Hinweis sagt, dass der echte Lauf hier geendet haette: ${JSON.stringify(wl?.hinweise)}`);
  check(leer.nodeRuns["Senden"]?.at(-1)?.output?.[0]?.[0]?.json?.dryRun === true, "Versand-Vorschau auch dann");
  // Im ECHTEN Lauf gibt es keine Stellvertreter: ohne Kandidaten endet er still, wie bisher.
  calls.length = 0;
  const echt = await runner.run(mk("wf_probe_echt", 999), { trigger: "manual" });
  check(echt.status === "success" && echt.nodeRuns["Warten"]?.at(-1)?.outputItems?.[0] === 0 && !calls.some((c) => c.name === "company_get"), `echter Lauf ohne Kandidaten nimmt keine Stellvertreter: ${JSON.stringify(echt.nodeRuns["Warten"]?.at(-1)?.outputItems)}`);
  // „Durchgelaufen“, aber nichts erreicht: die Zusammenfassung nennt den Schritt, an dem alles haengen blieb.
  check(/Schritt „Auswahl“ hat alle 3 Einträge aussortiert/.test(echt.summary ?? ""), `Zusammenfassung nennt die Engstelle: ${echt.summary}`);
  check(!/aussortiert|nichts geliefert/.test(ex.summary ?? ""), `ein Lauf, der bis zum Ende Eintraege hat, bekommt keinen solchen Hinweis: ${ex.summary}`);
  // Keine fertig verarbeitete Firma in der Liste: der Trockenlauf endet am Warten-Schritt und sagt es.
  globalThis.__vorgaenge = [{ transactionId: "tx_probe_neu1", totalCompanies: 1, stages: [], unavailableStages: [], rows: [zeile("n1", "pending")] }];
  const ohne = await runner.run(mk("wf_probe_ohne", 70), { trigger: "test", dryRun: true });
  check(ohne.status === "success" && /Trockenlauf endet hier/.test(ohne.nodeRuns["Warten"]?.at(-1)?.error ?? "") && !ohne.nodeRuns["Firma lesen"], `ohne Stellvertreter endet der Test am Warten-Schritt: ${ohne.nodeRuns["Warten"]?.at(-1)?.error}`);
  globalThis.__vorgaenge = undefined;
}

console.log("Vorgangs-Bewertung (Pipeline-Matrix)");
{
  const { bewertePipeline, beschreibeBefund } = await load("../src/main/transaction-pipeline.ts");
  const cell = (state, errorMessage) => ({ state, errorCount: 0, ...(errorMessage ? { errorMessage } : {}) });
  const row = (id, sc, pub, web, prof, kon, bew) => ({ companyId: id, cells: { masterData: cell("completed"), structuredContent: cell(sc, sc === "failed" ? "Zeitueberschreitung: Dieser Schritt hat zu lange gedauert" : undefined), companyPublication: cell(pub, pub === "failed" ? "Zeitueberschreitung" : undefined), website: cell(web), companyProfile: cell(prof), companyContact: cell(kon), companyEvaluation: cell(bew) } });
  // Nutzer-Screenshot: 4 Firmen mit Register/Publikation fehlgeschlagen, Profil wartet → NICHT abgeschlossen
  const offen = bewertePipeline({ transactionId: "t", totalCompanies: 5, stages: [], rows: [row("a", "failed", "failed", "pending", "pending", "pending", "pending"), row("b", "failed", "failed", "pending", "pending", "pending", "pending"), row("c", "failed", "failed", "completed", "completed", "completed", "completed"), row("d", "failed", "failed", "pending", "pending", "pending", "pending"), row("e", "skipped", "skipped", "completed", "completed", "failed", "skipped")] });
  check(!offen.abgeschlossen && offen.profilOffen === 3 && offen.profilFertig === 2, `Teilfehler + Profil offen → Vorgang laeuft noch: abgeschlossen=${offen.abgeschlossen} offen=${offen.profilOffen} fertig=${offen.profilFertig}`);
  const fertig = bewertePipeline({ transactionId: "t", totalCompanies: 5, stages: [], rows: [row("a", "failed", "failed", "completed", "completed", "completed", "completed"), row("b", "failed", "failed", "completed", "completed", "completed", "completed"), row("c", "failed", "failed", "completed", "completed", "completed", "completed"), row("d", "failed", "failed", "completed", "completed", "completed", "completed"), row("e", "skipped", "skipped", "completed", "completed", "failed", "skipped")] });
  // uebersprungen (bereits verarbeitet) = fertig
  const skip = bewertePipeline({ transactionId: "t", totalCompanies: 1, stages: [], rows: [row("a", "skipped", "skipped", "skipped", "skipped", "skipped", "skipped")] });
  check(skip.abgeschlossen && skip.firmen[0].state === "completed" && skip.profilFertig === 1, `uebersprungenes Profil zaehlt als fertig: ${JSON.stringify({ a: skip.abgeschlossen, s: skip.firmen[0].state })}`);
  const txt = beschreibeBefund(fertig);
  check(fertig.abgeschlossen && fertig.profilFertig === 5 && fertig.profilFehlgeschlagen === 0, `Alle Profile fertig → abgeschlossen, 5 fertig: ${JSON.stringify({ a: fertig.abgeschlossen, f: fertig.profilFertig })}`);
  check(/5 von 5 Firmenprofile fertig, Teilfehler bei Handelsregister, Jahresabschluesse/.test(txt.headline("„X“")), `Headline nennt Teilfehler statt Totalausfall: ${txt.headline("„X“")}`);
  check(txt.zeilen.some((z) => /Zeitueberschreitung/.test(z)) && txt.zeilen.some((z) => /nicht erreichbar/.test(z)), `Meldung nennt Ursache + Quellen-Hinweis: ${txt.zeilen.join(" | ")}`);
  check(txt.warnung, "Teilfehler → Warnstufe");
}

console.log("Abhaengigkeiten zur Laufzeit");
{
  llmPrompts.length = 0;
  const TX2 = "tx_publikation_offen";
  const mk = (id, nodes, connections) => mkDef(id, { name: id, description: "", nodes, connections, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ai = { id: "n2", position: [400, 0], name: "Kasse", type: "ai", mode: "allItems", parameters: { prompt: "Kurzuebersicht zu {{ $json.companyId }}: Kasse $kassenbestand ?? \"unbekannt\"", outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } };
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Warten", type: "wait", parameters: { transactionId: TX2, maxHours: 0.1 } },
    ai,
  ];
  const conn = { Start: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Kasse", index: 0 }]] } };
  // Trockenlauf: Profil fertig, Publikation offen → Warten (automatisch inkl. Jahresabschluesse) meldet "offen: Jahresabschluesse"
  const ex = await runner.run(mk("wf_dep", nodes, conn), { trigger: "test", dryRun: true });
  const hinweis = ex.nodeRuns["Warten"]?.at(-1)?.error ?? "";
  check(/offen: Jahresabschluesse/.test(hinweis), `Warten-Node wartet automatisch auf Jahresabschluesse ($kassenbestand): ${hinweis}`);
  // Nur Profil gefordert → gilt als abgeschlossen
  const nodesBis = nodes.map((n) => (n.name === "Warten" ? { ...n, parameters: { ...n.parameters, bis: ["companyProfile"] } } : n));
  const ex2 = await runner.run(mk("wf_dep2", nodesBis, conn), { trigger: "test", dryRun: true });
  const h2 = ex2.nodeRuns["Warten"]?.at(-1);
  check(!h2?.error && (h2?.hinweise ?? []).some((h) => /Gewartet auf: Firmenprofil/.test(h)), `bis=[Firmenprofil] → abgeschlossen: ${h2?.error ?? h2?.hinweise?.join("|")}`);
  // Firmen-Lauf in laufendem Vorgang: Node mit $kassenbestand wartet (Trockenlauf → Hinweis)
  const def3 = mkDef("wf_dep3", { name: "dep3", description: "", nodes: [{ id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} }, { ...ai, id: "n1", position: [200, 0] }], connections: { Start: { main: [[{ node: "Kasse", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "company" } });
  const ex3 = await runner.run(def3, { trigger: "test", dryRun: true, company: { companyId: "c1", transactionId: TX2 } });
  const h3 = ex3.nodeRuns["Kasse"]?.at(-1)?.hinweise ?? [];
  check(ex3.status === "success" && h3.some((h) => /Jahresabschluesse noch in Verarbeitung/.test(h)), `Node mit $kassenbestand in laufendem Vorgang: ${JSON.stringify(h3)} ${ex3.error ?? ""}`);
  // Vorgang mit fertiger Publikation (TX): keine Wartezeit, Hinweis mit Abhaengigkeit
  const ex4 = await runner.run({ ...def3, id: "wf_dep4" }, { trigger: "manual", company: { companyId: "c1", transactionId: TX } });
  const h4 = ex4.nodeRuns["Kasse"]?.at(-1)?.hinweise ?? [];
  check(ex4.status === "success" && h4.some((h) => /Abhaengigkeiten: Jahresabschluesse/.test(h) && /fehlgeschlagen: Jahresabschluesse/.test(h)), `Publikation fehlgeschlagen (Endzustand) → laeuft mit Fallback: ${JSON.stringify(h4)} ${ex4.error ?? ""}`);
}

console.log("Fortsetzen nach Neustart");
{
  calls.length = 0;
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Importieren", type: "transform", parameters: { fields: { transactionId: "{{ '" + TX + "' }}" } } },
    { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", maxHours: 1 } },
    { id: "n3", position: [600, 0], name: "Nur fertige", type: "filter", parameters: { condition: "{{ $json.state === 'completed' }}" } },
    { id: "n4", position: [800, 0], name: "Senden", type: "tool", mode: "perItem", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "fertig {{ $json.companyId }} aus {{ $('Importieren').item.json.transactionId }}" } } },
  ];
  const conn = { Start: { main: [[{ node: "Importieren", index: 0 }]] }, Importieren: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Nur fertige", index: 0 }]] }, "Nur fertige": { main: [[{ node: "Senden", index: 0 }]] } };
  const def = mkDef("wf_resume", { name: "Resume", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  // Gespeicherter Lauf, der im Warten-Node abgebrochen wurde (App beendet)
  const t = "2026-09-09T10:00:00.000Z";
  const stored = { id: "ex_resume1", workflowId: def.id, workflowName: def.name, workflowVersion: 1, trigger: "manual", dryRun: false, status: "running", startedAt: t, nodeRuns: {
    Start: [{ startedAt: t, finishedAt: t, status: "success", inputItems: 1, outputItems: [1], output: [[{ json: {}, pairedItem: { item: 0 } }]] }],
    Importieren: [{ startedAt: t, finishedAt: t, status: "success", inputItems: 1, outputItems: [1], output: [[{ json: { transactionId: TX }, pairedItem: { item: 0 } }]] }],
    Warten: [{ startedAt: t, status: "running", inputItems: 1, outputItems: [] }],
  } };
  const ex = await runner.resume(def, stored);
  check(ex.id === "ex_resume1" && ex.status === "success", `Lauf fortgesetzt und beendet: ${ex.id} ${ex.status} ${ex.error ?? ""}`);
  const runs = Object.fromEntries(Object.entries(ex.nodeRuns).map(([k, v]) => [k, v.at(-1)]));
  check(runs["Importieren"]?.finishedAt === t, "fertige Nodes liefen nicht erneut");
  check(runs["Warten"]?.status === "success" && runs["Warten"]?.outputItems?.[0] === 2, `Warten-Node neu gelaufen: ${runs["Warten"]?.status} ${JSON.stringify(runs["Warten"]?.outputItems)}`);
  const tg = calls.filter((c) => c.name === "telegram_send_message");
  check(tg.length === 1 && tg[0].args.text === `fertig c1 aus ${TX}`, `Nachfolger mit gespeicherten Vorgaenger-Ausgaben ($('Importieren')): ${JSON.stringify(tg.map((c) => c.args.text))}`);
  // Unterbrochen in einem Schreib-Node → abgebrochen mit Hinweis
  const stored2 = { ...stored, id: "ex_resume2", nodeRuns: { ...stored.nodeRuns, Warten: [{ startedAt: t, finishedAt: t, status: "success", inputItems: 1, outputItems: [2], output: [[{ json: { companyId: "c1", state: "completed", transactionId: TX } }, { json: { companyId: "c2", state: "failed" } }]] }], "Nur fertige": [{ startedAt: t, finishedAt: t, status: "success", inputItems: 2, outputItems: [1], output: [[{ json: { companyId: "c1", state: "completed" } }]] }], Senden: [{ startedAt: t, status: "running", inputItems: 1, outputItems: [] }] } };
  const ex2 = await runner.resume(def, stored2);
  check(ex2.status === "cancelled" && /Senden/.test(ex2.error ?? ""), `Unterbrochener Schreib-Node → abgebrochen mit Hinweis: ${ex2.status} ${ex2.error}`);
}

console.log("Passives Warten: Firmen einzeln weiterreichen, Lauf pausiert");
{
  calls.length = 0;
  const cell = (state) => ({ state, errorCount: 0 });
  const rowFor = (id, prof) => ({ companyId: id, cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("completed"), website: cell("completed"), companyProfile: cell(prof), companyContact: cell("completed"), companyEvaluation: cell("completed") } });
  globalThis.__streamPipeline = { transactionId: "tx_stream", totalCompanies: 3, stages: [], unavailableStages: [], rows: [rowFor("s1", "completed"), rowFor("s2", "pending"), rowFor("s3", "pending")] };
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Importieren", type: "transform", parameters: { fields: { transactionId: "{{ 'tx_stream' }}" } } },
    { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}" } },
    { id: "n3", position: [600, 0], name: "Nur fertige", type: "filter", parameters: { condition: "{{ $json.state === 'completed' }}" } },
    { id: "n4", position: [800, 0], name: "Senden", type: "tool", mode: "perItem", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "Bericht {{ $json.companyId }} ({{ $('Importieren').item.json.transactionId }})" } } },
  ];
  const conn = { Start: { main: [[{ node: "Importieren", index: 0 }]] }, Importieren: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Nur fertige", index: 0 }]] }, "Nur fertige": { main: [[{ node: "Senden", index: 0 }]] } };
  const def = mkDef("wf_stream", { name: "Stream", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex1 = await runner.run(def, { trigger: "manual" });
  const tg1 = calls.filter((c) => c.name === "telegram_send_message").map((c) => c.args.text);
  check(ex1.status === "waiting" && !ex1.finishedAt, `Lauf pausiert mit Status wartet: ${ex1.status} ${ex1.error ?? ""}`);
  check(ex1.waiting?.weitergegeben?.length === 1 && ex1.waiting.weitergegeben[0] === "s1" && ex1.waiting.offen === 2, `1 Firma weitergegeben, 2 offen: ${JSON.stringify(ex1.waiting)}`);
  check(tg1.length === 1 && /Bericht s1 \(tx_stream\)/.test(tg1[0]), `Folge-Schritte liefen fuer s1 sofort: ${JSON.stringify(tg1)}`);
  // nichts Neues → kein Weiterlauf
  const none = await runner.continueWaiting(def, executions.get(ex1.id));
  check(none === null, "ohne neue fertige Firmen passiert nichts");
  // s2 fertig, s3 fehlgeschlagen (Endzustand) → alles abgeschlossen
  globalThis.__streamPipeline.rows = [rowFor("s1", "completed"), rowFor("s2", "completed"), rowFor("s3", "failed")];
  calls.length = 0;
  const ex2 = await runner.continueWaiting(def, executions.get(ex1.id));
  const tg2 = calls.filter((c) => c.name === "telegram_send_message").map((c) => c.args.text);
  check(ex2 && ex2.id === ex1.id && ex2.status === "success" && !ex2.waiting, `Weitergefuehrt und abgeschlossen: ${ex2?.status} ${ex2?.error ?? ""}`);
  check(tg2.length === 1 && /Bericht s2/.test(tg2[0]), `Nur s2 berichtet (s3 gescheitert, s1 nicht doppelt): ${JSON.stringify(tg2)}`);
  check((ex2?.nodeRuns["Warten"]?.length ?? 0) === 2 && (ex2?.nodeRuns["Senden"]?.length ?? 0) === 2, `Warten/Senden je 2 Durchgaenge: ${ex2?.nodeRuns["Warten"]?.length}/${ex2?.nodeRuns["Senden"]?.length}`);
  // Abbrechen waehrend des Wartens
  globalThis.__streamPipeline.rows = [rowFor("s1", "completed"), rowFor("s2", "pending"), rowFor("s3", "pending")];
  const ex3 = await runner.run({ ...def, id: "wf_stream2" }, { trigger: "manual" });
  const c3 = runner.cancelWaiting(executions.get(ex3.id));
  check(ex3.status === "waiting" && c3.status === "cancelled", `Wartenden Lauf abbrechen: ${c3.status}`);
}

console.log("Warten mit „alle abwarten“: erst weiter, wenn alle Firmen fertig sind");
{
  calls.length = 0;
  const cell = (state) => ({ state, errorCount: 0 });
  const rowFor = (id, prof) => ({ companyId: id, cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("completed"), website: cell("completed"), companyProfile: cell(prof), companyContact: cell("completed"), companyEmail: cell("completed") } });
  globalThis.__streamPipeline = { transactionId: "tx_stream", totalCompanies: 3, stages: [], unavailableStages: [], rows: [rowFor("s1", "completed"), rowFor("s2", "pending"), rowFor("s3", "pending")] };
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Importieren", type: "transform", parameters: { fields: { transactionId: "{{ 'tx_stream' }}" } } },
    { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", sammeln: true } },
    { id: "n3", position: [600, 0], name: "Sammeln", type: "transform", mode: "allItems", parameters: { keepOnly: true, fields: { liste: "{{ $input.all().filter(i => i.json.state === 'completed').map(i => i.json.companyId).join(', ') }}" } } },
    { id: "n4", position: [800, 0], name: "Senden", type: "tool", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "Sammelbericht: {{ $json.liste }}" } } },
  ];
  const conn = { Start: { main: [[{ node: "Importieren", index: 0 }]] }, Importieren: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Sammeln", index: 0 }]] }, Sammeln: { main: [[{ node: "Senden", index: 0 }]] } };
  const def = mkDef("wf_sammeln", { name: "Sammeln", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex1 = await runner.run(def, { trigger: "manual" });
  const gesendet = () => calls.filter((c) => c.name === "telegram_send_message").map((c) => c.args.text);
  check(ex1.status === "waiting", `Lauf wartet: ${ex1.status} ${ex1.error ?? ""}`);
  check(ex1.waiting?.weitergegeben?.length === 0 && ex1.waiting.fertig === 1 && ex1.waiting.offen === 2, `nichts weitergegeben, Anzeige 1 fertig / 2 offen: ${JSON.stringify(ex1.waiting)}`);
  check(gesendet().length === 0, `noch kein Bericht, obwohl s1 fertig ist: ${JSON.stringify(gesendet())}`);
  // eine weitere Firma fertig, eine offen → weiter warten, Anzeige zaehlt mit
  globalThis.__streamPipeline.rows = [rowFor("s1", "completed"), rowFor("s2", "completed"), rowFor("s3", "pending")];
  const zwischen = await runner.continueWaiting(def, executions.get(ex1.id));
  check(zwischen === null && gesendet().length === 0, "solange eine Firma offen ist, laeuft nichts weiter");
  check(executions.get(ex1.id).waiting?.fertig === 2 && executions.get(ex1.id).waiting?.offen === 1, `Anzeige 2 fertig / 1 offen: ${JSON.stringify(executions.get(ex1.id).waiting)}`);
  // alle im Endzustand (s3 gescheitert) → alle auf einmal, EIN Bericht
  globalThis.__streamPipeline.rows = [rowFor("s1", "completed"), rowFor("s2", "completed"), rowFor("s3", "failed")];
  const ex2 = await runner.continueWaiting(def, executions.get(ex1.id));
  check(ex2 && ex2.status === "success" && !ex2.waiting, `abgeschlossen: ${ex2?.status} ${ex2?.error ?? ""}`);
  check(ex2?.nodeRuns["Warten"]?.at(-1)?.outputItems?.[0] === 3, `alle drei Firmen auf einmal: ${JSON.stringify(ex2?.nodeRuns["Warten"]?.at(-1)?.outputItems)}`);
  check(gesendet().length === 1 && gesendet()[0] === "Sammelbericht: s1, s2", `genau EIN Sammelbericht ueber die fertigen Firmen: ${JSON.stringify(gesendet())}`);
  // Vorgang schon beim ersten Durchgang fertig → kein Warten, sofort alle
  calls.length = 0;
  const ex3 = await runner.run({ ...def, id: "wf_sammeln2" }, { trigger: "manual" });
  check(ex3.status === "success" && gesendet().length === 1, `fertiger Vorgang laeuft ohne Pause durch: ${ex3.status} ${JSON.stringify(gesendet())}`);
}

console.log("Gescheiterte Schritte, die AVA noch wiederholt (PM-2026-0122)");
{
  const { bewertePipeline, beschreibeBefund, wachVermerken, WIEDERHOLUNG_FRIST_ALLE_MS, WIEDERHOLUNG_FRIST_EINZELN_MS } = await load("../src/main/transaction-pipeline.ts");
  const H = 3600_000;
  const jetzt = Date.now();
  const vor = (ms) => new Date(jetzt - ms).toISOString();
  const cell = (state, mehr = {}) => ({ state, errorCount: 0, ...mehr });
  // Zeitwaechter: gescheitert, kein nextRetryAt, nicht aufgegeben.
  const zeit = (seitMs) => cell("failed", { errorMessage: "Zeitüberschreitung: kein Lebenszeichen", nextRetryAt: null, giveUpAt: null, firstFailureAt: vor(seitMs), wiederholungGeplant: true });
  const aus = cell("failed", { errorMessage: "Kein Registereintrag gefunden", giveUpAt: vor(0), firstFailureAt: vor(0), wiederholungGeplant: false });
  const rowFor = (id, mehr = {}) => ({ companyId: id, cells: { masterData: cell("completed"), structuredContent: cell("completed"), companyPublication: cell("completed"), website: cell("completed"), companyProfile: cell("completed"), companyContact: cell("completed"), companyEmail: cell("completed"), ...mehr } });
  const stand = (...rows) => ({ transactionId: "tx_stream", totalCompanies: rows.length, stages: [], unavailableStages: [], rows });
  const lange = { jetzt, wiederDaSeit: jetzt - 48 * H };
  const register = ["companyProfile", "structuredContent"];
  const eine = (mehr, stufen, frist) => bewertePipeline(stand(rowFor("a", mehr)), stufen, { ...lange, ...frist }).firmen[0];

  const f1 = eine({ structuredContent: zeit(H) }, register);
  check(!f1.stufenFertig && f1.offeneStufen.join() === "structuredContent" && f1.nurNochWiederholung && !f1.vollstaendig, `Zeitüberschreitung mit geplanter Wiederholung ist offen: ${JSON.stringify(f1)}`);
  const f2 = eine({ structuredContent: aus }, register);
  check(f2.stufenFertig && f2.vollstaendig && f2.wiederholungStufen.length === 0, "endgültiger Fehler ist fertig, wie bisher");
  check(eine({ structuredContent: cell("failed", { errorMessage: "Zeitüberschreitung" }) }, register).stufenFertig, "Gateway ohne Angabe zur Wiederholung: wie bisher fertig");
  check(eine({ structuredContent: zeit(H) }).stufenFertig, "nicht geforderte Stufe hält nicht auf");
  check(eine({ structuredContent: zeit(WIEDERHOLUNG_FRIST_ALLE_MS + 1) }, register).stufenFertig, "nach 6 Stunden hält die Firma die anderen nicht mehr auf");
  check(!eine({ structuredContent: zeit(WIEDERHOLUNG_FRIST_ALLE_MS + 1) }, register, { fristMs: WIEDERHOLUNG_FRIST_EINZELN_MS }).stufenFertig, "einzeln weitergegeben: Geduld bis 24 Stunden");
  check(eine({ structuredContent: zeit(WIEDERHOLUNG_FRIST_EINZELN_MS + 1) }, register, { fristMs: WIEDERHOLUNG_FRIST_EINZELN_MS }).stufenFertig, "danach endet das Warten, auch wenn endlos wiederholt wird");
  check(!eine({ structuredContent: zeit(60 * H) }, register, { wiederDaSeit: jetzt - 10 * 60_000 }).stufenFertig, "nach einem Wochenende bekommt der Schritt noch einen Versuch");
  check(eine({ structuredContent: zeit(60 * H) }, register, { wiederDaSeit: jetzt - 2 * H }).stufenFertig, "die Nachfrist endet nach einer Stunde");
  check(eine({ structuredContent: zeit(1000) }, register, { fristMs: 0, wiederDaSeit: jetzt }).stufenFertig, "Frist 0 (Probelauf): nie warten");
  const f3 = eine({ website: zeit(H), companyProfile: cell("skipped"), companyContact: cell("skipped") }, ["companyProfile"]);
  check(f3.state === "pending" && f3.offeneStufen.join() === "companyProfile", `Profil hängt an der Website, die noch wiederholt wird: ${JSON.stringify(f3)}`);
  check(eine({ website: zeit(H), companyProfile: cell("skipped", { errorMessage: "Bereits verarbeitet" }) }, ["companyProfile"]).state === "completed", "ein begründet übersprungenes Profil bleibt fertig");
  const b = bewertePipeline(stand(rowFor("a", { companyProfile: zeit(H) }), rowFor("b")), undefined, lange);
  check(!b.abgeschlossen && b.profilFehlgeschlagen === 0 && b.profilOffen === 1 && b.inWiederholung === 1, `Vorgang gilt noch nicht als fertig: ${JSON.stringify({ ...b, firmen: undefined })}`);
  const text = beschreibeBefund(bewertePipeline(stand(rowFor("a", { structuredContent: zeit(H) }), rowFor("b")), undefined, lange)).zeilen.join(" | ");
  check(/Bei 1 Firma versucht AVA es von selbst noch einmal/.test(text), `Meldung sagt, dass wiederholt wird: ${text}`);

  // Ruhezustand: der Minutentakt setzt aus, danach laeuft die Nachfrist neu an.
  wachVermerken(jetzt + 3 * H);
  const wach = (seit) => bewertePipeline(stand(rowFor("a", { structuredContent: zeit(60 * H) })), register, { jetzt: seit }).firmen[0].stufenFertig;
  check(!wach(jetzt + 3 * H + 60_000) && wach(jetzt + 5 * H), "nach einer Lücke im Takt läuft die Nachfrist neu an");

  for (const sammeln of [false, true]) {
    calls.length = 0;
    const nodes = [
      { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
      { id: "n1", position: [200, 0], name: "Importieren", type: "transform", parameters: { fields: { transactionId: "{{ 'tx_stream' }}" } } },
      { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", bis: register, sammeln } },
      { id: "n3", position: [600, 0], name: "Senden", type: "tool", mode: "perItem", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "{{ $json.companyId }}:{{ $json.fehlgeschlageneStufen.length }}" } } },
    ];
    const conn = { Start: { main: [[{ node: "Importieren", index: 0 }]] }, Importieren: { main: [[{ node: "Warten", index: 0 }]] }, Warten: { main: [[{ node: "Senden", index: 0 }]] } };
    const def = mkDef(`wf_wdh_${sammeln}`, { name: "Wiederholung", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
    const gesendet = () => calls.filter((c) => c.name === "telegram_send_message").map((c) => c.args.text).sort().join(",");
    const art = sammeln ? "alle abwarten" : "einzeln";
    globalThis.__streamPipeline = stand(rowFor("s1"), rowFor("s2", { structuredContent: zeit(H) }), rowFor("s3", { structuredContent: aus }));
    const ex1 = await runner.run(def, { trigger: "manual" });
    check(ex1.status === "waiting" && ex1.waiting.offen === 1, `${art}: Lauf wartet auf die Wiederholung statt Erfolg zu melden: ${ex1.status} ${JSON.stringify(ex1.waiting)}`);
    check(gesendet() === (sammeln ? "" : "s1:0,s3:1"), `${art}: bis dahin weitergegeben: ${gesendet()}`);
    globalThis.__streamPipeline = stand(rowFor("s1"), rowFor("s2", { structuredContent: cell("in_progress") }), rowFor("s3", { structuredContent: aus }));
    check((await runner.continueWaiting(def, executions.get(ex1.id))) === null, `${art}: während der Wiederholung passiert nichts`);
    globalThis.__streamPipeline = stand(rowFor("s1"), rowFor("s2"), rowFor("s3", { structuredContent: aus }));
    const ex2 = await runner.continueWaiting(def, executions.get(ex1.id));
    check(ex2?.status === "success" && gesendet() === "s1:0,s2:0,s3:1", `${art}: jede Firma genau einmal, die späte mit Ergebnis: ${ex2?.status} ${gesendet()}`);
    const hinweise = Object.values(ex2.nodeRuns).flat().flatMap((r) => r.hinweise ?? []).join(" ");
    check(/Endgültig gescheitert: s3 \(Handelsregister\)/.test(hinweise) && !/s2 \(/.test(hinweise), `${art}: Bericht nennt den endgültigen Fall: ${hinweise}`);
    check((await runner.continueWaiting(def, executions.get(ex1.id))) === null, `${art}: danach kein weiterer Durchgang`);
    // Abschlussbericht (PM-2026-0123): die Firma steht mit Schritt und Grund vorn in der Zusammenfassung.
    const fehlt = ex2.unvollstaendig ?? [];
    check(fehlt.length === 1 && fehlt[0].companyId === "s3" && fehlt[0].stand === "gescheitert" && fehlt[0].stufen.join() === "Handelsregister" && /^1 Firma nicht vollständig: /.test(ex2.summary) && /\(Handelsregister\)/.test(ex2.summary), `${art}: Abschluss nennt die offene Firma: ${ex2.summary}`);
  }
  globalThis.__streamPipeline = stand(rowFor("s1", { structuredContent: zeit(72 * H + 3 * H) }));
  const spaet = bewertePipeline(globalThis.__streamPipeline, register, lange).firmen;
  const { gescheitertText } = await load("../src/main/transaction-pipeline.ts");
  const { offeneFirmenAus, merkeOffeneFirmen } = await load("../src/main/workflows/offene-firmen.ts");
  const { offeneFirmaSatz, unvollstaendigText, unvollstaendigKurz } = await load("../src/shared/workflow-types.ts");
  const bef = (...rows) => bewertePipeline(stand(...rows), register, lange);
  const offen1 = offeneFirmenAus(bef(rowFor("s1", { structuredContent: zeit(75 * H) }), rowFor("s2", { structuredContent: cell("in_progress") }), rowFor("s3")), register, ["s1", "s3"], false);
  check(offen1.length === 1 && offen1[0].stand === "wiederholung", `noch wartende Firmen zählen vor Ablauf der Frist nicht: ${JSON.stringify(offen1)}`);
  const offen2 = offeneFirmenAus(bef(rowFor("s2", { structuredContent: cell("in_progress") }), rowFor("s3")), register, ["s3"], true);
  check(offen2.length === 1 && offen2[0].companyId === "s2" && offen2[0].stand === "offen" && /noch nicht fertig/.test(offeneFirmaSatz({ ...offen2[0], transactionId: "t" })), "am Ende der Frist zählen auch die übrigen");
  const lauf = { unvollstaendig: [{ companyId: "x", name: "Alt GmbH", stufen: ["Website"], stand: "gescheitert", transactionId: "a" }] };
  merkeOffeneFirmen(lauf, "b", offen1);
  check(lauf.unvollstaendig.length === 2, "zweiter Vorgang im selben Lauf kommt dazu");
  merkeOffeneFirmen(lauf, "a", [{ companyId: "x", stufen: ["Website"], stand: "gescheitert" }]);
  check(lauf.unvollstaendig.find((f) => f.companyId === "x").name === "Alt GmbH", "bekannter Name bleibt");
  merkeOffeneFirmen(lauf, "a", []); merkeOffeneFirmen(lauf, "b", []);
  check(!("unvollstaendig" in lauf), "gelingt ein Schritt später doch, fällt die Firma heraus");
  const viele = Array.from({ length: 5 }, (_, i) => ({ companyId: `c${i}`, name: `Firma ${i}`, stufen: ["Website"], stand: "gescheitert", transactionId: "t" }));
  check(unvollstaendigText(viele) === "5 Firmen nicht vollständig: Firma 0 (Website), Firma 1 (Website), Firma 2 (Website) und 2 weitere" && unvollstaendigKurz([]) === null, `Kurzfassung: ${unvollstaendigText(viele)}`);
  check(offeneFirmaSatz({ stand: "wiederholung", grund: "Portal war nicht erreichbar. AVA versucht es später erneut.", stufen: [], companyId: "c", transactionId: "t" }) === "Portal war nicht erreichbar. AVA versucht es später erneut." && offeneFirmaSatz({ stand: "wiederholung", grund: "Zeitlimit", stufen: [], companyId: "c", transactionId: "t" }) === "Zeitlimit. AVA versucht es von selbst weiter.", "Grund und Ausblick, nicht doppelt");
  check(/Trotz Wiederholungen noch nicht gelungen: s1 \(Handelsregister\)/.test(gescheitertText(spaet, register)), `nach Ablauf der Frist offen benannt: ${gescheitertText(spaet, register)}`);
}

console.log("Leere Eingabe: Tool-/KI-/Warten-Node ueberspringen statt Fehler");
{
  calls.length = 0;
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Kandidaten", type: "tool", mode: "allItems", parameters: { tool: "discovery_candidates", args: {} } },
    { id: "n2", position: [400, 0], name: "Nie", type: "filter", parameters: { condition: "{{ $json.matchScore > 1000 }}" } },
    { id: "n3", position: [600, 0], name: "Import starten", type: "tool", mode: "allItems", confirmed: true, parameters: { tool: "discovery_decide", args: { decisions: "{{ $input.all().map(i => ({ discoveryId: i.json.discoveryId, decision: 'imported' })) }}" } } },
    { id: "n4", position: [800, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}" } },
    { id: "n5", position: [1000, 0], name: "KI", type: "ai", mode: "allItems", parameters: { prompt: "x", outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } },
    { id: "n6", position: [1200, 0], name: "Senden", type: "tool", mode: "perItem", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "{{ $json.text }}" } } },
  ];
  const conn = {}; for (let i = 0; i < nodes.length - 1; i++) conn[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, index: 0 }]] };
  const def = mkDef("wf_leer_eingabe", { name: "leer", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex = await runner.run(def, { trigger: "manual" });
  check(ex.status === "success", `Lauf endet erfolgreich mit 0 Firmen: ${ex.status} ${ex.error ?? ""}`);
  check(!calls.some((c) => c.name === "discovery_decide" || c.name === "telegram_send_message"), `Import/Telegram nicht aufgerufen: ${calls.map((c) => c.name).join(",")}`);
  check((ex.nodeRuns["Import starten"]?.at(-1)?.hinweise ?? []).some((h) => /Keine Eingabe-Items/.test(h)), `Hinweis am uebersprungenen Node: ${JSON.stringify(ex.nodeRuns["Import starten"]?.at(-1)?.hinweise)}`);
}

console.log("Firmen-Kontext je Item (flacher Workflow ohne feste Firma)");
{
  calls.length = 0; llmPrompts.length = 0;
  const nodes = [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Importieren", type: "transform", parameters: { fields: { transactionId: "{{ '" + TX + "' }}" } } },
    { id: "n2", position: [400, 0], name: "Warten", type: "wait", parameters: { transactionId: "{{ $json.transactionId }}", bis: ["companyProfile"] } },
    { id: "n3", position: [600, 0], name: "Nur fertige", type: "filter", parameters: { condition: "{{ $json.state === 'completed' }}" } },
    { id: "n4", position: [800, 0], name: "Kurz", type: "ai", mode: "perItem", parameters: { prompt: "Kurzuebersicht zu {{ $company.name }}: Kasse $kassenbestand ?? \"kein Kassenbestand\"", outputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } } },
    { id: "n5", position: [1000, 0], name: "Senden", type: "tool", mode: "perItem", confirmed: true, parameters: { tool: "telegram_send_message", args: { text: "{{ $company.name }}: {{ $json.text }}" } } },
  ];
  const conn = {}; for (let i = 0; i < nodes.length - 1; i++) conn[nodes[i].name] = { main: [[{ node: nodes[i + 1].name, index: 0 }]] };
  const def = mkDef("wf_itemkontext", { name: "flach", description: "", nodes, connections: conn, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const ex = await runner.run(def, { trigger: "manual" });
  check(ex.status === "success", `Status: ${ex.status} ${ex.error ?? ""}`);
  const ai = llmPrompts.filter((p) => /Kurzuebersicht zu/.test(p));
  check(ai.some((p) => /Kurzuebersicht zu Beta AG/.test(p) && /Beta AG/.test(p.split("Schema:")[0] ?? "")), `KI-Node bekommt Kontext + $company.name der Item-Firma: ${ai.map((p) => p.slice(-90)).join(" | ")}`);
  check(ai.some((p) => /1,2 Mio\. EUR/.test(p)), `Platzhalter je Item aus Firmen-Kontext befuellt: ${ai.map((p) => p.slice(-60)).join(" | ")}`);
  const tg = calls.filter((c) => c.name === "telegram_send_message").map((c) => c.args.text);
  check(tg.length === 1 && /^Beta AG: KI-Text/.test(tg[0]), `Telegram je Firma mit $company.name: ${JSON.stringify(tg)}`);
  const { lesbarerFehler } = await load("../src/main/transaction-pipeline.ts");
  const l = lesbarerFehler("stale element reference: stale element not found in the current frame\n  (Session info: chrome=152.0.7977.83)");
  check(/Element veraltet/.test(l) && !/Session info/.test(l), `Selenium-Fehler lesbar: ${l}`);
}

console.log("Freigaben: einmal je Schritt und Lauf, selbststaendig ohne Rueckfrage und Deckel");
{
  const approvals = [];
  const fStore = { ...store, listApprovals: () => approvals, saveApprovals: (l) => { approvals.splice(0, approvals.length, ...l); } };
  let geoeffnet = 0;
  const fTools = new Map([
    ["liste_lesen", tool("liste_lesen", () => ({ rows: Array.from({ length: 12 }, (_, i) => ({ id: `k${i}` })) }))],
    ["entwurf_ablegen", tool("entwurf_ablegen", async (a, ctx) => {
      const v = await ctx.ui.confirmAction({ kind: "additive", prompt: `Entwurf ${a.id} ablegen?`, confirmValue: "ja", options: [{ value: "ja", label: "Ablegen" }, { value: "nein", label: "Abbrechen" }] }, ctx.signal);
      return v === "ja" ? { ok: true } : { error: "abgelehnt" };
    })],
    ["kontakt_loeschen", tool("kontakt_loeschen", async (a, ctx) => {
      const v = await ctx.ui.confirmAction({ kind: "destructive", prompt: `Kontakt ${a.id} löschen?`, confirmValue: "ja", options: [{ value: "ja", label: "Löschen" }, { value: "nein", label: "Abbrechen" }] }, ctx.signal);
      return v === "ja" ? { ok: true } : { error: "abgelehnt" };
    })],
  ]);
  const fRunner = new WorkflowRunner({
    registry: { get: (n) => fTools.get(n), list: () => [...fTools.values()] },
    store: fStore, providers,
    getAutonomyLevel: () => "none",
    emit: (f) => { if (f.kind === "approval-open") { geoeffnet++; setTimeout(() => fRunner.resolveApproval(f.approval.id, true), 5); } },
    audit: () => {},
    getDefinition: () => null,
    gatewayRequest: async () => { throw new Error("kein Gateway"); },
    notify: () => {},
  });
  const mk = (id, settings) => mkDef(id, { name: id, description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Liste", type: "tool", mode: "allItems", parameters: { tool: "liste_lesen", args: {}, outputPath: "rows" } },
    { id: "n2", position: [400, 0], name: "Entwürfe", type: "tool", mode: "perItem", parameters: { tool: "entwurf_ablegen", args: { id: "{{ $json.id }}" }, itemKey: "id" } },
    { id: "n3", position: [600, 0], name: "Löschen", type: "tool", mode: "perItem", parameters: { tool: "kontakt_loeschen", args: { id: "{{ $json.id }}" }, itemKey: "id" } },
  ], connections: { Start: { main: [[{ node: "Liste", index: 0 }]] }, Liste: { main: [[{ node: "Entwürfe", index: 0 }]] }, "Entwürfe": { main: [[{ node: "Löschen", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none", maxItemsPerRun: 100, ...settings } });
  calls.length = 0;
  const ex1 = await fRunner.run(mk("wf_fragen", {}), { trigger: "manual" });
  check(ex1.status === "success" && geoeffnet === 2, `vorher fragen: 12 Einträge, 2 Schritte → genau 2 Freigaben: ${ex1.status} ${geoeffnet} ${ex1.error ?? ""}`);
  check(calls.filter((c) => c.name === "kontakt_loeschen").length === 12, `alle 12 Löschungen nach einer Freigabe`);
  check(/Freigabe gilt für diesen Schritt in diesem Lauf \(12 Einträge\)/.test(approvals[0]?.prompt ?? ""), `Freigabe-Text nennt die Einträge: ${approvals[0]?.prompt}`);
  geoeffnet = 0; calls.length = 0;
  const ex2 = await fRunner.run(mk("wf_selbst", { autonomous: true, maxItemsPerRun: 5 }), { trigger: "manual" });
  check(ex2.status === "success" && geoeffnet === 0, `selbstständig: keine Freigabe, auch nicht fürs Löschen, Chat-Modus „none“ egal: ${ex2.status} ${geoeffnet} ${ex2.error ?? ""}`);
  check(calls.filter((c) => c.name === "kontakt_loeschen").length === 12, `selbstständig: maxItemsPerRun 5 greift nicht (12 gelöscht)`);
  const ex3 = await fRunner.run(mk("wf_deckel", { autonomous: false, maxItemsPerRun: 5 }), { trigger: "manual" });
  check(ex3.status === "error" && /Item-Grenze/.test(ex3.error ?? ""), `ohne selbstständig greift die Item-Grenze weiter: ${ex3.error}`);

  // Waehrend eine Freigabe wartet, steht das Zeitlimit des Laufs (vorher brach es jede Freigabe
  // nach einer Stunde ab). Zeitlimit hier 60 ms, Entscheidung nach 150 ms.
  const sRunner = new WorkflowRunner({
    registry: { get: (n) => fTools.get(n), list: () => [...fTools.values()] },
    store: fStore, providers,
    getAutonomyLevel: () => "none",
    emit: (f) => { if (f.kind === "approval-open") setTimeout(() => sRunner.resolveApproval(f.approval.id, true), 150); },
    audit: () => {},
    getDefinition: () => null,
    gatewayRequest: async () => { throw new Error("kein Gateway"); },
    notify: () => {},
  });
  const langsam = mk("wf_freigabe_lang", { timeoutMinutes: 0.001 });
  langsam.nodes = langsam.nodes.slice(0, 3);
  langsam.connections = { Start: langsam.connections.Start, Liste: langsam.connections.Liste };
  const exLang = await sRunner.run(langsam, { trigger: "manual" });
  check(exLang.status === "success", `Freigabe länger als das Zeitlimit: Lauf läuft nach der Entscheidung weiter: ${exLang.status} ${exLang.error ?? ""}`);

  // „Immer freigeben“: erster Schritt dauerhaft, zweiter (Löschen) nur für den Lauf.
  const gespeichert = new Map();
  const iStore = { ...fStore, get: (id) => gespeichert.get(id) ?? null, save: (d) => { gespeichert.set(d.id, structuredClone(d)); return d; } };
  let geoeffnet2 = 0;
  const iRunner = new WorkflowRunner({
    registry: { get: (n) => fTools.get(n), list: () => [...fTools.values()] },
    store: iStore, providers,
    getAutonomyLevel: () => "none",
    emit: (f) => { if (f.kind === "approval-open") { geoeffnet2++; const immer = f.approval.nodeName === "Entwürfe"; check(f.approval.immerMoeglich === true, `Schreib-Schritt bietet „Immer freigeben“ (${f.approval.nodeName})`); setTimeout(() => iRunner.resolveApproval(f.approval.id, true, undefined, immer), 5); } },
    audit: () => {},
    getDefinition: () => null,
    gatewayRequest: async () => { throw new Error("kein Gateway"); },
    notify: () => {},
  });
  const def = mk("wf_immer", {});
  gespeichert.set(def.id, structuredClone(def));
  const ex4 = await iRunner.run(structuredClone(def), { trigger: "manual" });
  check(ex4.status === "success" && geoeffnet2 === 2, `Lauf 1: zwei Freigaben (eine mit „immer“): ${ex4.status} ${geoeffnet2} ${ex4.error ?? ""}`);
  const nachher = gespeichert.get(def.id);
  check(nachher.nodes.find((n) => n.name === "Entwürfe")?.confirmed === true && !nachher.nodes.find((n) => n.name === "Löschen")?.confirmed, "„Immer freigeben“ speichert nur diesen Schritt als freigegeben");
  geoeffnet2 = 0;
  const ex5 = await iRunner.run(structuredClone(nachher), { trigger: "manual" });
  check(ex5.status === "success" && geoeffnet2 === 1, `Lauf 2: nur noch der Lösch-Schritt fragt: ${ex5.status} ${geoeffnet2}`);
  geoeffnet2 = 0;
  const alleFrei = structuredClone(nachher);
  for (const n of alleFrei.nodes) if (n.type === "tool") n.confirmed = true;
  const ex6 = await iRunner.run(alleFrei, { trigger: "manual" });
  check(ex6.status === "success" && geoeffnet2 === 0, `freigegebener Lösch-Schritt fragt nicht: ${ex6.status} ${geoeffnet2}`);
}

console.log("Auf die Heute-Liste: heute_vormerken je Person (Umsetzungskatalog B4, PM-2026-0068)");
{
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { buildHeuteTools } = await load("../src/main/agent/tools/heute.ts");
  const { HeuteDienst } = await load("../src/main/heute/dienst.ts");
  const { toolActionKind } = await load("../src/main/workflows/catalog.ts");
  const kontakte = { firmenkontakt: { telefon: ["+49 5221 100 0"] }, personen: [{ personId: "p1", name: "Erika Beispiel", rolle: "Geschäftsführerin", telefon: "+49 5221 100 12" }] };
  const dienst = new HeuteDienst({ dir: mkdtempSync(join(tmpdir(), "wf-heute-")), alerts: () => [], kontakte: async () => kontakte, relevanz: async () => new Map(), angemeldet: () => true, geaendert: () => {} });
  const vormerken = buildHeuteTools({ get: () => dienst, settings: () => null, erlaubt: () => true }).find((t) => t.name === "heute_vormerken");
  check(toolActionKind("heute_vormerken") === "additive", "heute_vormerken ist im Workflow additiv (Trockenlauf nur Vorschau)");
  const hTools = new Map([
    ["personen_lesen", tool("personen_lesen", () => ({ personen: [
      { companyId: "c1", name: "Hans Chef", rolle: "Geschäftsführer", linkedin: "https://www.linkedin.com/in/hans-chef" },
      { companyId: "c1", name: "Erika Beispiel", rolle: "Geschäftsführerin" },
      { companyId: "c2", name: "Otto Dritter", rolle: "Inhaber" },
    ] }))],
    ["company_get", tools.get("company_get")],
    ["heute_vormerken", vormerken],
  ]);
  let freigaben = 0;
  // Zustand des Workflows bleibt zwischen den Laeufen erhalten (wie im Betrieb): bereits verarbeitete
  // Items duerfen das Auffrischen spaeterer Laeufe nicht verhindern.
  const zustand = {};
  const hStore = { ...store, getState: (id) => (zustand[id] ??= { processedKeys: {}, mailsToday: { day: "", count: 0 }, scopeRuns: {} }), saveState: (id, s) => { zustand[id] = structuredClone(s); } };
  const hRunner = new WorkflowRunner({
    registry: { get: (n) => hTools.get(n), list: () => [...hTools.values()] },
    store: hStore, providers,
    // Chat-Modus „vorher fragen“ und Schritt NICHT freigegeben: trotzdem keine Freigabe dazwischen.
    getAutonomyLevel: () => "none",
    emit: (f) => { if (f.kind === "approval-open") { freigaben++; setTimeout(() => hRunner.resolveApproval(f.approval.id, false), 5); } },
    audit: () => {},
    getDefinition: () => null,
    gatewayRequest: async () => { throw new Error("kein Gateway"); },
    notify: () => {},
  });
  const def = mkDef("wf_heute", { name: "GGF auf die Heute-Liste", description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Personen", type: "tool", mode: "allItems", parameters: { tool: "personen_lesen", args: {} } },
    { id: "n2", position: [400, 0], name: "Auf die Heute-Liste", type: "tool", mode: "perItem", parameters: { tool: "heute_vormerken", args: { companyId: "{{ $json.companyId }}", personName: "{{ $json.name }}", rolle: "{{ $json.rolle }}", linkedin: "{{ $json.linkedin }}", anlass: "Gesellschafter-Geschäftsführung, passt zum Profil" } } },
  ], connections: { Start: { main: [[{ node: "Personen", index: 0 }]] }, Personen: { main: [[{ node: "Auf die Heute-Liste", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const anrufe = () => dienst.liste().eintraege.filter((e) => e.signalArt === "vorgemerkt");

  const probe = await hRunner.run(def, { trigger: "test", dryRun: true });
  const vorschau = probe.nodeRuns["Auf die Heute-Liste"]?.at(-1)?.output?.[0] ?? [];
  check(probe.status === "success" && anrufe().length === 0, `Trockenlauf legt nichts an: ${probe.status} ${probe.error ?? ""} / ${anrufe().length}`);
  check(vorschau.length === 3 && vorschau.every((i) => i.json.dryRun === true && i.json.vorschau?.vorschau === true && i.json.vorschau?.angelegt === 1), `Trockenlauf zeigt je Person, was entstuende: ${JSON.stringify(vorschau.map((i) => i.json.vorschau?.eintraege?.[0]?.status))}`);

  const echt = await hRunner.run(def, { trigger: "manual" });
  check(echt.status === "success" && freigaben === 0, `echter Lauf ohne Freigabe dazwischen: ${echt.status} ${echt.error ?? ""} Freigaben=${freigaben}`);
  const l = anrufe();
  check(l.length === 3 && l.filter((e) => e.companyId === "c1").length === 2, `je Person ein Eintrag, zwei bei derselben Firma: ${JSON.stringify(l.map((e) => [e.companyId, e.person?.name]))}`);
  const hans = l.find((e) => e.person?.name === "Hans Chef");
  check(hans?.companyName === "Beta AG" && l.find((e) => e.companyId === "c2")?.companyName === "Firma c2", `Firmenname aus den Stammdaten: ${JSON.stringify(l.map((e) => e.companyName))}`);
  check(hans?.quellen?.some((q) => q.url === `/workflows/wf_heute?lauf=${echt.id}` && /GGF auf die Heute-Liste/.test(q.titel)), `Quelle = Workflow mit Lauf: ${JSON.stringify(hans?.quellen)}`);
  check(hans?.kanal?.art === "zentrale" && hans.weitereKanaele?.[0]?.art === "linkedin", `Weg: Zentrale, LinkedIn als Nebenweg: ${JSON.stringify([hans?.kanal, hans?.weitereKanaele])}`);
  check(l.find((e) => e.person?.name === "Erika Beispiel")?.kanal?.art === "durchwahl", "Erika mit Durchwahl aus den Kontakten");

  const nochmal = await hRunner.run(def, { trigger: "manual" });
  check(nochmal.status === "success" && anrufe().length === 3, `erneuter Lauf legt keine Doppel an: ${anrufe().length}`);
  const ergebnis = nochmal.nodeRuns["Auf die Heute-Liste"]?.at(-1)?.output?.[0] ?? [];
  check(ergebnis.length === 3 && ergebnis.every((i) => i.json.status === "aufgefrischt"), `Ergebnis je Person „aufgefrischt“ (als Items fuer Folge-Schritte): ${JSON.stringify(ergebnis.map((i) => i.json.status))}`);
  check(!(zustand.wf_heute?.processedKeys?.["Auf die Heute-Liste"]?.length), `keine Sperre „schon verarbeitet“ am Schritt: ${JSON.stringify(zustand.wf_heute?.processedKeys)}`);

  dienst.rueckmeldung(hans.id, { art: "erledigt", ergebnis: "erreicht" });
  check(anrufe().length === 2 && anrufe().some((e) => e.person?.name === "Erika Beispiel"), "Abhaken einer Person laesst die andere derselben Firma stehen");
  const dritter = await hRunner.run(def, { trigger: "manual" });
  const s = (dritter.nodeRuns["Auf die Heute-Liste"]?.at(-1)?.output?.[0] ?? []).map((i) => i.json.status);
  check(dritter.status === "success" && anrufe().length === 2 && s.filter((x) => x === "uebersprungen").length === 1, `Erledigtes kommt beim naechsten Lauf nicht wieder: ${JSON.stringify(s)}`);
  // PM-2026-0121: Uebersprungenes steht mit Anzahl, Person und Grund am Schritt, die Ausgabe bleibt je Person ein Item.
  const hinweise = (r) => (r.nodeRuns["Auf die Heute-Liste"]?.at(-1)?.hinweise ?? []).filter((h) => /übersprungen/.test(h));
  check(hinweise(dritter).length === 1 && /^Ein Eintrag übersprungen \(Hans Chef, Beta AG\): \S/.test(hinweise(dritter)[0]), `Hinweis am Lauf: ${JSON.stringify(hinweise(dritter))}`);
  check(s.length === 3 && hinweise(echt).length === 0, `ohne Uebersprungenes kein Hinweis, Ausgabe unveraendert: ${s.length} ${JSON.stringify(hinweise(echt))}`);
  const probe2 = await hRunner.run(def, { trigger: "test", dryRun: true });
  check(hinweise(probe2).length === 1, `auch der Trockenlauf nennt es: ${JSON.stringify(hinweise(probe2))}`);
}

console.log("Trockenlauf schreibt nie, auch wenn der Katalog ein Werkzeug als lesend fuehrt");
{
  // Befund 2026-12-15: Der Katalog stuft nach dem Namen ein. firma_neu_verarbeiten gilt als lesend,
  // fragt aber selbst nach einer Schreib-Bestaetigung. Mit Vollmacht (hier: "mutating" wie Voll-auto)
  // schrieb so ein Werkzeug im Trockenlauf echt. Die Personensuche ist jetzt ausdruecklich schreibend.
  const { toolActionKind } = await load("../src/main/workflows/catalog.ts");
  const geschrieben = [];
  const fragtUndSchreibt = (name) => tool(name, async (a, c) => {
    const v = await c.ui.confirmAction({ kind: "additive", prompt: `${name}: anlegen?`, confirmValue: "ja", options: [{ value: "ja", label: "Anlegen" }, { value: "nein", label: "Abbrechen" }] }, c.signal);
    if (v !== "ja") return { ok: false, abgebrochen: true };
    geschrieben.push(name);
    return { ok: true, angelegt: 1 };
  });
  tools.set("firma_neu_verarbeiten", fragtUndSchreibt("firma_neu_verarbeiten"));
  tools.set("person_recherche", fragtUndSchreibt("person_recherche"));
  check(toolActionKind("firma_neu_verarbeiten") === "read", "Ausgangslage: der Katalog fuehrt firma_neu_verarbeiten als lesend");
  check(toolActionKind("person_recherche") === "additive", "die Personensuche gilt als schreibend");
  const mk = (id, toolName) => mkDef(id, { name: id, description: "", nodes: [
    { id: "n0", position: [0, 0], name: "Start", type: "trigger", parameters: {} },
    { id: "n1", position: [200, 0], name: "Schritt", type: "tool", mode: "allItems", parameters: { tool: toolName, args: {} } },
  ], connections: { Start: { main: [[{ node: "Schritt", index: 0 }]] } }, trigger: { kind: "manual" }, variables: {}, origin: { kind: "manual" }, settings: { scope: "none" } });
  const trocken = await runner.run(mk("wf_trocken_lesend", "firma_neu_verarbeiten"), { trigger: "test", dryRun: true });
  const aus = trocken.nodeRuns["Schritt"]?.at(-1)?.output?.[0]?.[0]?.json;
  check(trocken.status === "success" && geschrieben.length === 0 && aus?.abgebrochen === true, `Trockenlauf: Werkzeug laeuft, bekommt aber keine Bestaetigung: ${trocken.status} ${JSON.stringify(aus)} geschrieben=${JSON.stringify(geschrieben)}`);
  const vorAufrufe = calls.filter((x) => x.name === "person_recherche").length;
  const trocken2 = await runner.run(mk("wf_trocken_suche", "person_recherche"), { trigger: "test", dryRun: true });
  const aus2 = trocken2.nodeRuns["Schritt"]?.at(-1)?.output?.[0]?.[0]?.json;
  check(trocken2.status === "success" && aus2?.dryRun === true && calls.filter((x) => x.name === "person_recherche").length === vorAufrufe, `Trockenlauf: die Personensuche wird gar nicht ausgefuehrt, nur als Vorschau gezeigt: ${JSON.stringify(aus2)}`);
  const echt = await runner.run(mk("wf_echt_lesend", "firma_neu_verarbeiten"), { trigger: "manual" });
  check(echt.status === "success" && geschrieben.join(",") === "firma_neu_verarbeiten", `echter Lauf mit Vollmacht bleibt, wie er war: ${echt.status} ${JSON.stringify(geschrieben)}`);
}

if (fails > 0) { console.log(`\n${fails} Fehler`); process.exit(1); }
console.log("\nEngine-Tests ok");

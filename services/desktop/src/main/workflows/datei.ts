// Workflows als Datei weitergeben (Wunsch Patrick 2027-01-02): Teilen ging nur innerhalb der
// eigenen Organisation. Die Datei ist JSON und traegt nur den Ablauf selbst.
//
// Nicht in der Datei: Zugaenge, Laeufe, angeheftete Testdaten, Freigaben, Firmenlisten und
// Verweise auf Vorgaenge oder Kontaktstrecken; beim Empfaenger gaebe es sie nicht oder sie
// gehoeren nicht ihm. Eine Datei kommt von aussen: gelesen wird nur, was wir kennen, und
// uebernommen wird ohne Freigaben und ohne laufenden Ausloeser.

import { autoLayoutRaster } from "./layout";
import { normalizeNodeInput, normalizeTrigger, normalizeVariables, parseDefinition, validateDefinition } from "./store";
import { toolActionKind } from "./catalog";
import { DEFAULT_WORKFLOW_SETTINGS, type WorkflowConnections, type WorkflowDefinition, type WorkflowImportVorschau, type WorkflowNode, type WorkflowSettings, type WorkflowTrigger } from "../../shared/workflow-types";

export const WORKFLOW_DATEI_FORMAT = "ava-workflow";
export const WORKFLOW_DATEI_VERSION = 1;
export const WORKFLOW_DATEI_MAX_BYTES = 2_000_000;
const MAX_WORKFLOWS = 20;
const MAX_TIEFE = 40;
/** Verweis auf einen Workflow derselben Datei (statt der lokalen id). */
const VERWEIS = "datei:";

export interface WorkflowInDatei {
  schluessel: string;
  name: string;
  description: string;
  nodes: WorkflowNode[];
  connections: WorkflowConnections;
  variables: WorkflowDefinition["variables"];
  trigger: WorkflowTrigger;
  settings: WorkflowSettings;
}

export interface WorkflowDatei {
  format: typeof WORKFLOW_DATEI_FORMAT;
  formatVersion: number;
  exportiertAm: string;
  avaVersion: string;
  /** Der eigentliche Workflow; die uebrigen sind Unter- und Fehler-Workflows, die er braucht. */
  hauptWorkflow: string;
  workflows: WorkflowInDatei[];
  /** Kurzname → Anzeigename der verbundenen Dienste, damit ein fehlender Dienst beim Namen genannt wird. */
  dienste?: Record<string, string>;
}

export interface DateiUmfeld {
  toolExists: (name: string) => boolean;
}

// ---- Gemeinsames ------------------------------------------------------------

const objekt = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const istAusdruck = (v: string): boolean => /\{\{[\s\S]*?\}\}/.test(v);
const werkzeug = (n: WorkflowNode): string => (n.type === "tool" && typeof n.parameters.tool === "string" ? n.parameters.tool : "");

/** Alle Texte eines Werts mit ihrem Feldnamen. */
function* texte(v: unknown, feld = "", tiefe = 0): Generator<{ feld: string; text: string }> {
  if (tiefe > MAX_TIEFE) return;
  if (typeof v === "string") yield { feld, text: v };
  else if (Array.isArray(v)) for (const x of v) yield* texte(x, feld, tiefe + 1);
  else if (objekt(v)) for (const [k, x] of Object.entries(v)) yield* texte(x, k, tiefe + 1);
}

/** Feldnamen, deren feste Werte nur in der AVA der Person gelten, die den Workflow gebaut hat. */
const FREMDE_VERWEISE: Array<[RegExp, string]> = [
  [/^strecke(Id)?$/, "eine Kontaktstrecke"],
  [/^leadId$/, "einen Lead"],
  [/^zielgruppeId$/, "eine Zielgruppe"],
  [/^transactionId$/, "einen Vorgang"],
  [/^discoveryIds?$/, "einen Radar-Kandidaten"],
  [/^(personId|contactId)$/, "eine bestimmte Person"],
  [/^companyIds?$/, "eine bestimmte Firma"],
];

/** Feste Angaben im Ablauf, die beim Weitergeben auffallen muessen: Mailadressen, Verweise, Dateipfade. */
function festeAngaben(w: Pick<WorkflowInDatei, "nodes" | "variables" | "description">): string[] {
  const out: string[] = [];
  const pruefe = (wo: string, wert: unknown): void => {
    const mails = new Set<string>();
    const verweise = new Set<string>();
    let pfad = false;
    for (const { feld, text } of texte(wert)) {
      for (const m of text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []) mails.add(m);
      if (/(^|[\s"'(])(\/Users\/|\/home\/|[A-Za-z]:\\)/.test(text)) pfad = true;
      if (!text.trim() || istAusdruck(text)) continue;
      for (const [re, was] of FREMDE_VERWEISE) if (re.test(feld)) verweise.add(was);
    }
    if (mails.size > 0) out.push(`${wo} enthält ${mails.size === 1 ? "eine feste Mailadresse" : "feste Mailadressen"}: ${[...mails].slice(0, 5).join(", ")}.`);
    for (const v of verweise) out.push(`${wo} ist auf ${v} festgelegt.`);
    if (pfad) out.push(`${wo} enthält den Pfad zu einer Datei auf einem bestimmten Rechner.`);
  };
  for (const n of w.nodes) pruefe(`Schritt „${n.name}“`, { ...n.parameters, hinweisText: n.notes ?? "" });
  for (const [k, v] of Object.entries(w.variables)) pruefe(`Die Variable „${v.label || k}“`, { [k]: v.value });
  pruefe("Die Beschreibung", w.description);
  return out;
}

// ---- Export -----------------------------------------------------------------

/** Ausloeser ohne Bezuege, die nur hier gelten. */
function ausloeserOhneBezug(t: WorkflowTrigger): WorkflowTrigger {
  if (t.kind !== "schedule") return t;
  const { companyIds: _ids, companySource, ...rest } = t;
  void _ids;
  const quelle = companySource && companySource.kind !== "transaction" && companySource.kind !== "strecke" && companySource.kind !== "list" ? companySource : undefined;
  return { ...rest, ...(quelle ? { companySource: quelle } : {}) };
}

/** Zeitplan, der seine Firmen aus einer Liste, einem Vorgang oder einer Strecke nahm: die Quelle fehlt beim Empfaenger. */
const verlorEineFirmenquelle = (t: WorkflowTrigger): boolean =>
  t.kind === "schedule" && ((t.companyIds?.length ?? 0) > 0 || (!!t.companySource && ["transaction", "strecke"].includes(t.companySource.kind)));

export function workflowDateiErstellen(
  haupt: WorkflowDefinition,
  umfeld: { hole: (id: string) => WorkflowDefinition | null; avaVersion: string; jetzt?: Date; dienste?: Array<{ slug: string; name: string }> },
): { datei: WorkflowDatei; hinweise: string[] } {
  const schluessel = new Map<string, string>([[haupt.id, "w1"]]);
  const reihe: WorkflowDefinition[] = [haupt];
  const hinweise: string[] = [];
  const workflows: WorkflowInDatei[] = [];
  const verweis = (id: string, von: string, wozu: string): string | null => {
    const da = schluessel.get(id);
    if (da) return VERWEIS + da;
    const def = umfeld.hole(id);
    if (!def || reihe.length >= MAX_WORKFLOWS) {
      hinweise.push(`„${von}“ verweist auf ${wozu}, den es hier nicht mehr gibt. Er fehlt in der Datei.`);
      return null;
    }
    const k = `w${reihe.length + 1}`;
    schluessel.set(id, k);
    reihe.push(def);
    return VERWEIS + k;
  };
  for (let i = 0; i < reihe.length; i++) {
    const w = reihe[i]!;
    const nodes = w.nodes.map((n) => {
      const { confirmed: _c, ...rest } = n;
      void _c;
      if (n.type !== "subworkflow" || typeof n.parameters.workflowId !== "string") return rest;
      return { ...rest, parameters: { ...n.parameters, workflowId: verweis(n.parameters.workflowId, w.name, "einen Unter-Workflow") ?? "" } };
    });
    const { autonomous: _a, autonomy: _b, errorWorkflowId, ...settings } = w.settings;
    void _a;
    void _b;
    const fehler = errorWorkflowId ? verweis(errorWorkflowId, w.name, "einen Workflow für Fehler") : null;
    workflows.push({
      schluessel: schluessel.get(w.id)!,
      name: w.name,
      description: w.description,
      nodes,
      connections: w.connections,
      variables: w.variables,
      trigger: ausloeserOhneBezug(w.trigger),
      settings: { ...settings, autonomy: "none", ...(fehler ? { errorWorkflowId: fehler } : {}) },
    });
    if (verlorEineFirmenquelle(w.trigger)) hinweise.push(`Die Firmenauswahl im Zeitplan von „${w.name}“ ist nicht in der Datei. Sie wird beim Empfänger neu festgelegt.`);
  }
  const kurznamen = (umfeld.dienste ?? []).filter((d) => workflows.some((w) => w.nodes.some((n) => werkzeug(n).startsWith(`mcp_${d.slug}_`))));
  return {
    datei: {
      format: WORKFLOW_DATEI_FORMAT,
      formatVersion: WORKFLOW_DATEI_VERSION,
      exportiertAm: (umfeld.jetzt ?? new Date()).toISOString(),
      avaVersion: umfeld.avaVersion,
      hauptWorkflow: "w1",
      workflows,
      ...(kurznamen.length > 0 ? { dienste: Object.fromEntries(kurznamen.map((d) => [d.slug, d.name])) } : {}),
    },
    hinweise: [...workflows.flatMap((w) => festeAngaben(w).map((h) => (w === workflows[0] ? h : `${w.name}: ${h}`))), ...hinweise],
  };
}

/** Dateiname ohne Zeichen, die Windows oder macOS ablehnen. */
export function workflowDateiname(name: string): string {
  const sauber = name.replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return `${sauber || "Workflow"}.ava-workflow.json`;
}

// ---- Lesen ------------------------------------------------------------------

/** Tief kopieren und dabei Schluessel weglassen, die an den Prototyp gehen. */
function saeubern(v: unknown, tiefe = 0): unknown {
  if (tiefe > MAX_TIEFE) throw new Error("Die Datei ist zu tief verschachtelt.");
  if (Array.isArray(v)) return v.map((x) => saeubern(x, tiefe + 1));
  if (!objekt(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (k !== "__proto__" && k !== "constructor" && k !== "prototype") out[k] = saeubern(x, tiefe + 1);
  return out;
}

const NODE_FELDER = ["id", "name", "type", "position", "parameters", "mode", "disabled", "onError", "retryOnFail", "maxTries", "waitBetweenTriesSec", "notes", "dependsOn"] as const;
const SETTINGS_FELDER = ["timeoutMinutes", "maxItemsPerRun", "maxMailsPerDay", "notifyOnFinish", "errorWorkflowId", "scope"] as const;
const auswahl = (o: Record<string, unknown>, felder: readonly string[]): Record<string, unknown> => Object.fromEntries(felder.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

function workflowLesen(roh: unknown, schluessel: string): WorkflowInDatei {
  if (!objekt(roh) || !Array.isArray(roh.nodes) || roh.nodes.length === 0) throw new Error("In der Datei steht kein vollständiger Workflow (die Schritte fehlen).");
  const name = typeof roh.name === "string" && roh.name.trim() ? roh.name.trim().slice(0, 120) : "Importierter Workflow";
  const nodes = autoLayoutRaster(
    roh.nodes.map((n, i) => {
      if (!objekt(n)) throw new Error(`„${name}“: Schritt ${i + 1} ist unlesbar.`);
      const r = normalizeNodeInput(n);
      if (r.fehler) throw new Error(`„${name}“: Schritt „${String(n.name ?? i + 1)}“ nennt keine Funktion.`);
      const k = auswahl(r.node, NODE_FELDER);
      return { ...k, id: typeof k.id === "string" && k.id.trim() ? k.id : `n${i + 1}` } as unknown as WorkflowNode;
    }),
  );
  const settings = objekt(roh.settings) ? auswahl(roh.settings, SETTINGS_FELDER) : {};
  const jetzt = new Date(0).toISOString();
  const entwurf = {
    id: schluessel,
    name,
    description: typeof roh.description === "string" ? roh.description.slice(0, 2000) : "",
    version: 1,
    nodes,
    connections: objekt(roh.connections) ? roh.connections : {},
    variables: normalizeVariables(roh.variables),
    trigger: ausloeserOhneBezug(normalizeTrigger(roh.trigger).trigger),
    // Fremde Datei: jeder schreibende Schritt fragt, auch wenn der Chat auf „Voll-auto“ steht.
    settings: { ...DEFAULT_WORKFLOW_SETTINGS, ...settings, autonomy: "none", autonomous: false },
    origin: { kind: "import" },
    enabled: false,
    createdAt: jetzt,
    updatedAt: jetzt,
    createdBy: "user",
  };
  let def: WorkflowDefinition;
  try {
    def = parseDefinition(entwurf);
  } catch (err) {
    throw new Error(`„${name}“ passt nicht zu dieser AVA: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const [von, k] of Object.entries(def.connections)) {
    const ok = objekt(k) && Array.isArray(k.main) && k.main.every((ziele) => Array.isArray(ziele) && ziele.every((z) => objekt(z) && typeof z.node === "string"));
    if (!ok) throw new Error(`„${name}“: Die Verbindung ab Schritt „${von}“ ist unlesbar.`);
  }
  return { schluessel, name: def.name, description: def.description, nodes: def.nodes, connections: def.connections, variables: def.variables, trigger: def.trigger, settings: def.settings };
}

/** Datei lesen und pruefen. Wirft mit einem Satz, den der Nutzer versteht. */
export function workflowDateiLesen(text: string): WorkflowDatei {
  if (Buffer.byteLength(text, "utf8") > WORKFLOW_DATEI_MAX_BYTES) throw new Error("Die Datei ist zu groß für einen Workflow (höchstens 2 MB).");
  let roh: unknown;
  try {
    roh = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Das ist keine gültige Workflow-Datei (kein lesbares JSON).");
  }
  const d = saeubern(roh);
  if (!objekt(d)) throw new Error("Das ist keine Workflow-Datei aus AVA.");
  // Auch eine einzelne Definition ohne Umschlag annehmen (z. B. aus dem Chat kopiert).
  const einzeln = d.format === undefined && Array.isArray(d.nodes);
  if (!einzeln && d.format !== WORKFLOW_DATEI_FORMAT) throw new Error("Das ist keine Workflow-Datei aus AVA.");
  if (!einzeln && typeof d.formatVersion === "number" && d.formatVersion > WORKFLOW_DATEI_VERSION) throw new Error("Die Datei stammt aus einer neueren AVA. Bitte aktualisiere AVA und versuche es noch einmal.");
  const liste = einzeln ? [d] : Array.isArray(d.workflows) ? d.workflows : [];
  if (liste.length === 0) throw new Error("In der Datei steht kein Workflow.");
  if (liste.length > MAX_WORKFLOWS) throw new Error(`Die Datei enthält mehr als ${MAX_WORKFLOWS} Workflows.`);
  const workflows = liste.map((w, i) => workflowLesen(w, objekt(w) && typeof w.schluessel === "string" && w.schluessel.trim() ? w.schluessel.trim().slice(0, 40) : `w${i + 1}`));
  if (new Set(workflows.map((w) => w.schluessel)).size !== workflows.length) throw new Error("Die Datei ist beschädigt: Ein Workflow kommt doppelt vor.");
  const haupt = typeof d.hauptWorkflow === "string" && workflows.some((w) => w.schluessel === d.hauptWorkflow) ? d.hauptWorkflow : workflows[0]!.schluessel;
  const dienste = objekt(d.dienste) ? Object.fromEntries(Object.entries(d.dienste).filter((e): e is [string, string] => typeof e[1] === "string").slice(0, 50).map(([k, v]) => [k, v.slice(0, 80)])) : undefined;
  return {
    format: WORKFLOW_DATEI_FORMAT,
    formatVersion: WORKFLOW_DATEI_VERSION,
    exportiertAm: typeof d.exportiertAm === "string" ? d.exportiertAm.slice(0, 40) : "",
    avaVersion: typeof d.avaVersion === "string" ? d.avaVersion.slice(0, 20) : "",
    hauptWorkflow: haupt,
    workflows,
    ...(dienste ? { dienste } : {}),
  };
}

// ---- Uebernehmen ------------------------------------------------------------

/** Nur ein Zeitplan oder ein Ereignis startet von selbst; der bleibt nach dem Import pausiert. */
export const startetVonSelbst = (t: WorkflowTrigger): boolean => t.kind === "schedule" || t.kind === "event";

/** Die Datei als Entwuerfe fuer den Speicher: neue ids, Verweise aufgeloest, Haupt-Workflow zuletzt. */
export function importEntwuerfe(
  datei: WorkflowDatei,
  umfeld: { neueId: () => string; nameVergeben: (name: string) => boolean },
): Array<Omit<WorkflowInDatei, "schluessel"> & { id: string; origin: { kind: "import" }; enabled: boolean }> {
  const ids = new Map(datei.workflows.map((w) => [w.schluessel, umfeld.neueId()]));
  const ziel = (v: unknown): string | null => (typeof v === "string" && v.startsWith(VERWEIS) ? (ids.get(v.slice(VERWEIS.length)) ?? null) : null);
  const belegt = new Set<string>();
  const freierName = (name: string): string => {
    const frei = (n: string): boolean => !umfeld.nameVergeben(n) && !belegt.has(n.toLowerCase());
    let n = name;
    for (let i = 2; !frei(n); i++) n = `${name.slice(0, 110)} (${i})`;
    belegt.add(n.toLowerCase());
    return n;
  };
  const geordnet = [...datei.workflows.filter((w) => w.schluessel !== datei.hauptWorkflow), ...datei.workflows.filter((w) => w.schluessel === datei.hauptWorkflow)];
  return geordnet.map((w) => {
    const { errorWorkflowId, ...settings } = w.settings;
    const fehler = ziel(errorWorkflowId);
    return {
      id: ids.get(w.schluessel)!,
      name: freierName(w.name),
      description: w.description,
      nodes: w.nodes.map((n) => (n.type === "subworkflow" ? { ...n, parameters: { ...n.parameters, workflowId: ziel(n.parameters.workflowId) ?? "" } } : n)),
      connections: w.connections,
      variables: w.variables,
      trigger: w.trigger,
      settings: { ...settings, ...(fehler ? { errorWorkflowId: fehler } : {}) },
      origin: { kind: "import" as const },
      enabled: !startetVonSelbst(w.trigger),
    };
  });
}

/** Was der Nutzer vor dem Import wissen muss. */
export function importVorschau(datei: WorkflowDatei, umfeld: DateiUmfeld): WorkflowImportVorschau {
  const haupt = datei.workflows.find((w) => w.schluessel === datei.hauptWorkflow)!;
  const weitere = datei.workflows.filter((w) => w !== haupt);
  const alle = [haupt, ...weitere];
  const aktiv = alle.flatMap((w) => w.nodes.filter((n) => !n.disabled));
  const namen = aktiv.map(werkzeug).filter(Boolean);
  // Ein Werkzeug eines nicht verbundenen Dienstes kennen wir nicht: im Zweifel schreibt es.
  const schreibt = (n: WorkflowNode): boolean => n.type === "tool" && (toolActionKind(werkzeug(n)) !== "read" || (/^(mcp|a2a)_/.test(werkzeug(n)) && !umfeld.toolExists(werkzeug(n))));
  const fehlt = (n: WorkflowNode): boolean => n.type === "tool" && !umfeld.toolExists(werkzeug(n));

  const voraussetzungen: string[] = [];
  const fehlend = aktiv.filter(fehlt);
  const dienstVon = (t: string): string | null => {
    if (!t.startsWith("mcp_")) return null;
    const bekannt = Object.entries(datei.dienste ?? {}).sort((a, b) => b[0].length - a[0].length).find(([slug]) => t.startsWith(`mcp_${slug}_`));
    return bekannt ? bekannt[1] : (t.split("_")[1] ?? t);
  };
  for (const d of new Set(fehlend.map((n) => dienstVon(werkzeug(n))).filter((x): x is string => x !== null))) {
    const betroffen = fehlend.filter((n) => dienstVon(werkzeug(n)) === d).map((n) => `„${n.name}“`);
    voraussetzungen.push(`Der Dienst ${d} ist bei dir nicht verbunden oder heißt anders. Betroffen: ${betroffen.slice(0, 5).join(", ")}.`);
  }
  for (const n of fehlend.filter((x) => dienstVon(werkzeug(x)) === null)) voraussetzungen.push(`Schritt „${n.name}“ braucht eine Funktion, die es in deiner AVA nicht gibt (${werkzeug(n)}).`);
  const radar = namen.some((n) => n.startsWith("discovery_") || n.startsWith("radar_") || n === "onboarding_startliste") || alle.some((w) => (w.trigger.kind === "event" && w.trigger.event.startsWith("radar.")) || (w.trigger.kind === "schedule" && w.trigger.companySource?.kind === "radarHot"));
  if (radar) voraussetzungen.push("Die Firmen kommen aus deinem eigenen Radar. Dein Idealkundenprofil und deine Region bestimmen also, wen der Workflow findet.");
  if (haupt.trigger.kind === "schedule" && haupt.settings.scope !== "none" && !haupt.trigger.companySource) voraussetzungen.push("Für den Zeitplan wählst du noch die Firmen aus.");

  const angaben = alle.flatMap((w) => festeAngaben(w).map((h) => (w === haupt ? h : `${w.name}: ${h}`)));
  const maengel = alle.flatMap((w) =>
    validateDefinition({ ...w, id: w.schluessel } as unknown as WorkflowDefinition, () => true, (id) => (datei.workflows.find((x) => VERWEIS + x.schluessel === id) as unknown as WorkflowDefinition | undefined) ?? null).map((p) => (p.node ? `Schritt „${p.node}“: ${p.message}` : p.message)),
  );
  return {
    name: haupt.name,
    beschreibung: haupt.description,
    ausloeser: haupt.trigger,
    pausiert: startetVonSelbst(haupt.trigger),
    schritte: haupt.nodes.filter((n) => n.type !== "trigger" && n.type !== "note").map((n) => ({ name: n.name, schreibt: schreibt(n), ...(n.disabled ? { aus: true } : {}) })),
    weitere: weitere.map((w) => w.name),
    voraussetzungen,
    angaben,
    maengel,
  };
}

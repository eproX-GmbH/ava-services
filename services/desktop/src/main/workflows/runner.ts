// W1 — Workflow-Engine: fuehrt eine Definition deterministisch aus.
//
// Reihenfolge nach n8n v1: ein Node laeuft, sobald alle seine Vorgaenger
// fertig sind; unter mehreren bereiten Nodes gewinnt der obere, dann der
// linke (Position). Items fliessen als `{ json, pairedItem }`; ein Node
// laeuft je Item (perItem) oder einmal fuer alle (allItems).
//
// Schreib-Nodes laufen unbeaufsichtigt nur, wenn die Vollmacht die Klasse
// deckt oder der Node freigegeben ist (`confirmed`); sonst haelt der Lauf
// an und legt eine Freigabe an (Human-in-the-Loop), EINMAL je Schritt und
// Lauf. `mail_send` braucht IMMER Freigabe oder `confirmed` und unterliegt
// dem Tages-Deckel. Ausnahme `settings.autonomous` („laeuft selbststaendig“,
// Joyce 2026-11-09): alles ohne Rueckfrage, auch Loeschendes, ohne Deckel.

import { bewertePipeline, fetchPipeline, gescheitertText, WIEDERHOLUNG_FRIST_ALLE_MS, WIEDERHOLUNG_FRIST_EINZELN_MS, type VorgangsBefund } from "../transaction-pipeline";
import { PIPELINE_STAGES, STAGE_LABELS, downstreamNodes, nodeRequirementsMitSub, waitStages, type PipelineStage } from "../../shared/workflow-dependencies";
import { randomUUID } from "node:crypto";
import { offeneFirmaSatz, unvollstaendigKurz, unvollstaendigText, zielVerfehltText, type WorkflowWaiting } from "../../shared/workflow-types";
import { merkeOffeneFirmen, offeneFirmenAus } from "./offene-firmen";
import type { ToolRegistry } from "../agent/tool-registry";
import type { ToolContext } from "../agent/types";
import { TROCKENLAUF_OHNE_SCHREIBEN, UiBridge, autonomyCovers, trockenlaufAntwort, type ActionKind, type RemoteAskHandler } from "../agent/ui-bridge";
import type { AgentChoiceOption, AutonomyLevel } from "../../shared/types";
import type { LlmProviderManager } from "../agent/providers";
import { buildMessages, parseJsonObject, streamToText } from "../link-monitor/llm";
import type {
  WorkflowApproval,
  WorkflowDefinition,
  WorkflowExecution,
  WorkflowImporte,
  WorkflowItem,
  WorkflowNode,
  WorkflowNodeRun,
  WorkflowProgressFrame,
} from "../../shared/workflow-types";
import type { WorkflowStore, WorkflowState } from "./store";
import { isToolAllowedInWorkflows, toolActionKind } from "./catalog";
import { versandStreng } from "../agent/versand";
import { filterHinweise, namenKlammer, resultToItems, uebersprungeneAus, uebersprungenHinweise, werIst, type Aussortiert, type Uebersprungen } from "./runner-items";
import { fehlendeAngaben } from "./feld-pruefung";
import { Herkunft, personImEintrag } from "./herkunft";
import { istEinEintrag, merkeErgebnisFelder } from "./ergebnisfelder";
import { engstelleText, ersteEngstelle } from "./engstelle";
import { AUFRAEUMEN_WERKZEUG, liefertVorschau, mitWorkflowLauf, prueftDoppelSelbst } from "./lauf-kontext";
import { AUFRAEUMEN_FRIST_TAGE, aufraeumText, bestandMerken, bringtFirmen, raeumeAuf, vorgaengeAus, vorgangsLage, type AufraeumDeps } from "./aufraeumen";
import { buildCompanyContext, type CompanyContext, type CompanyScope } from "./context";
import { applyPlaceholders, findPlaceholders, resolvePlaceholdersWithLlm } from "./placeholders";
import { evaluate, resolveValue, type ExpressionContext } from "./expressions";

const MAX_STORED_ITEMS = 200;
const MAX_STORED_ITEM_BYTES = 64 * 1024;
/** Maximale Wartezeit auf Daten-Abhaengigkeiten je Node (Publikationen dauern lange). */
const DEPENDENCY_WAIT_MS = 6 * 3600_000;
/** Passives Warten auf einen Vorgang: spaetestens danach geht es mit den fertigen Firmen weiter. */
const WAIT_MAX_DAYS_DEFAULT = 14;
/** Probelauf: so viele schon verarbeitete Firmen springen am Warten-Schritt als Stellvertreter ein. */
const PROBE_FIRMEN = 2;
const MAX_SUBWORKFLOW_DEPTH = 3;
/** So lange gilt der gemerkte Stand von „Meine Firmen“ innerhalb eines Import-Schritts (aufraeumen.ts). */
const BESTAND_ALT_MS = 60_000;
const APPROVAL_TIMEOUT_MS = 48 * 3600_000;
/** Einzeln weitergegebene Firmen halten niemanden auf und duerfen laenger auf Wiederholungen warten. */
const wartefrist = (sammeln: boolean): { fristMs: number } => ({ fristMs: sammeln ? WIEDERHOLUNG_FRIST_ALLE_MS : WIEDERHOLUNG_FRIST_EINZELN_MS });
/** Beginn des Fehlertexts, wenn die Mail-Obergrenze je Tag erreicht ist (Meldung nur einmal je Tag). */
export const MAIL_CAP_FEHLER = "Tages-Obergrenze für Mails erreicht";

const ITEM_KEY_CANDIDATES = ["discoveryId", "messageId", "id", "companyId", "contactId", "dealId", "email", "domain", "url", "profileUrl"];

export interface RunnerDeps {
  registry: ToolRegistry;
  store: WorkflowStore;
  providers: LlmProviderManager;
  getAutonomyLevel: () => AutonomyLevel;
  emit: (frame: WorkflowProgressFrame) => void;
  audit: (entry: { action: string; severity: "info" | "warning" | "error"; summary: string; metadata: Record<string, unknown> }) => void;
  /** Sub-Workflows: Definition nachladen. */
  getDefinition: (id: string) => WorkflowDefinition | null;
  /** Gateway-Lesezugriff (Warten auf Vorgangs-Abschluss). */
  gatewayRequest: <T>(path: string) => Promise<T>;
  /** Neu importierte Firmen am Ende aufraeumen (PM-2026-0093); fehlt es, meldet der Schritt einen Fehler. */
  aufraeumen?: Omit<AufraeumDeps, "request">;
  /** Meldung an den Nutzer (Meldungen-Panel, OS-Notification, Telegram). */
  notify: (m: { art: "fertig" | "freigabe" | "fehler"; title: string; body: string; workflowId: string; executionId: string; approvalId?: string; dedupKey?: string }) => void;
}

export interface RunOptions {
  trigger: WorkflowExecution["trigger"];
  dryRun?: boolean;
  inputItems?: WorkflowItem[];
  signal?: AbortSignal;
  depth?: number;
  /** Firma des Laufs (Pflicht bei settings.scope === "company"). */
  company?: CompanyScope;
  /** „Bis hierhin ausfuehren“: nach diesem Node stoppen. */
  untilNode?: string;
  /** Zeitplan-Lauf, der einen versaeumten Uhrzeit-Termin nachholt (Termin ISO). */
  nachgeholt?: string;
  /** Intern: unterbrochenen Lauf fortsetzen (siehe resume()). */
  resumeFrom?: { execution: WorkflowExecution; doneOutputs: Map<string, WorkflowItem[][]> };
  /** Intern: wartenden Lauf am Warten-Node mit neu fertigen Firmen weiterfuehren (siehe continueWaiting()). */
  continueAt?: { node: string; items: WorkflowItem[]; warten: WorkflowWaiting | null; hinweis: string };
  /** Intern: alle Schritte sind durch, nur noch aufraeumen (siehe aufraeumenAmEnde()). */
  nurAufraeumen?: boolean;
  /** Intern (Sub-Workflow): Importe zaehlen fuer den Hauptlauf mit. */
  importe?: WorkflowImporte;
}

interface PendingApproval {
  approval: WorkflowApproval;
  resolve: (r: { approved: boolean; note?: string }) => void;
}

export class WorkflowRunner {
  private readonly running = new Map<string, { abort: AbortController; execution: WorkflowExecution }>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();

  constructor(private readonly deps: RunnerDeps) {}

  isRunning(workflowId: string): boolean {
    for (const r of this.running.values()) if (r.execution.workflowId === workflowId) return true;
    return false;
  }

  /**
   * v0.1.607 — Unterbrochenen Lauf (App beendet/aktualisiert) fortsetzen.
   * Nur wenn der unterbrochene Schritt ein Warten-Node ist: Das Warten ist
   * idempotent, die Eingaben liegen als gespeicherte Ausgabe der Vorgaenger
   * vor. Sonst wird der Lauf als abgebrochen markiert (ein Schreib-Schritt
   * koennte doppelt laufen).
   */
  async resume(def: WorkflowDefinition, stored: WorkflowExecution): Promise<WorkflowExecution> {
    const abbrechen = (grund: string): WorkflowExecution => {
      const ex: WorkflowExecution = { ...stored, status: "cancelled", finishedAt: new Date().toISOString(), error: grund };
      for (const runs of Object.values(ex.nodeRuns)) {
        const r = runs.at(-1);
        if (r && r.status === "running") {
          r.status = "error";
          r.error = grund;
          r.finishedAt = ex.finishedAt;
        }
      }
      this.deps.store.saveExecution(ex);
      this.deps.emit({ kind: "execution-finished", execution: ex });
      this.deps.audit({ action: "workflow.run.cancelled", severity: "warning", summary: `Workflow „${def.name}“: ${grund}`, metadata: { workflowId: def.id, executionId: ex.id } });
      return ex;
    };
    if (this.running.has(stored.id)) return stored;
    // Mitten im Aufraeumen beendet: weitermachen, erledigte Firmen werden dabei erkannt.
    if ((stored.importe?.begonnen || stored.waiting?.aufraeumen) && stored.aufraeumen?.length) return this.aufraeumenFortsetzen(def, stored);
    const offen = Object.entries(stored.nodeRuns).filter(([, runs]) => runs.at(-1)?.status === "running");
    const [nodeName] = offen[0] ?? [];
    const node = nodeName ? def.nodes.find((n) => n.name === nodeName) : undefined;
    if (!node) return abbrechen("Durch Neustart abgebrochen (kein fortsetzbarer Schritt) — bitte erneut starten.");
    if (node.type !== "wait") return abbrechen(`Durch Neustart abgebrochen im Schritt „${node.name}“ — bitte erneut starten (nur ein Warten-Schritt wird automatisch fortgesetzt).`);
    const doneOutputs = new Map<string, WorkflowItem[][]>();
    for (const [name, runs] of Object.entries(stored.nodeRuns)) {
      const r = runs.at(-1);
      if (!r || name === nodeName) continue;
      if ((r.status === "success" || r.status === "skipped") && r.output) doneOutputs.set(name, r.output);
    }
    // Vorgaenger des Warten-Nodes muessen Ausgaben haben, sonst fehlt die Eingabe.
    const vorgaenger = Object.entries(def.connections).filter(([, c]) => (c.main ?? []).flat().some((t) => t.node === nodeName)).map(([from]) => from);
    if (vorgaenger.length > 0 && !vorgaenger.some((v) => doneOutputs.has(v))) {
      return abbrechen(`Durch Neustart abgebrochen: Eingaben fuer „${node.name}“ nicht gespeichert — bitte erneut starten.`);
    }
    const unterbrochen = stored.nodeRuns[node.name]!.at(-1)!;
    unterbrochen.status = "error";
    unterbrochen.error = "Durch Neustart unterbrochen — wird fortgesetzt.";
    unterbrochen.finishedAt = new Date().toISOString();
    return this.run(def, {
      trigger: stored.trigger,
      dryRun: stored.dryRun,
      ...(stored.scope ? { company: stored.scope } : {}),
      resumeFrom: { execution: stored, doneOutputs },
    });
  }

  /**
   * v0.1.610 — Wartenden Lauf pruefen und mit neu fertigen Firmen weiterfuehren.
   * Wird vom Scheduler im Minutentakt aufgerufen. Gibt den (ggf. weiter
   * wartenden) Lauf zurueck; null, wenn nichts zu tun war.
   */
  async continueWaiting(def: WorkflowDefinition, stored: WorkflowExecution): Promise<WorkflowExecution | null> {
    const w = stored.waiting;
    if (!w || stored.status !== "waiting" || this.running.has(stored.id)) return null;
    if (w.aufraeumen) {
      const lage = stored.importe ? await vorgangsLage(stored.importe, this.deps.gatewayRequest) : null;
      if (stored.importe && !lage) return null; // Gateway gerade nicht erreichbar, naechster Takt
      if (lage && lage.offen > 0 && Date.now() <= Date.parse(w.bis)) {
        if (w.offen !== lage.offen || w.fertig !== lage.fertig.size) {
          stored.waiting = { ...w, offen: lage.offen, fertig: lage.fertig.size };
          this.deps.store.saveExecution(stored);
        }
        return null;
      }
      return this.aufraeumenFortsetzen(def, stored);
    }
    const node = def.nodes.find((n) => n.name === w.node);
    if (!node) {
      const ex: WorkflowExecution = { ...stored, status: "cancelled", finishedAt: new Date().toISOString(), error: `Warten-Node „${w.node}“ existiert nicht mehr.`, waiting: undefined };
      this.deps.store.saveExecution(ex);
      this.deps.emit({ kind: "execution-finished", execution: ex });
      return ex;
    }
    const sammeln = node.parameters.sammeln === true;
    const stufen = w.stufen.filter((s): s is PipelineStage => (PIPELINE_STAGES as readonly string[]).includes(s));
    let befund: VorgangsBefund;
    try {
      befund = bewertePipeline(await fetchPipeline(this.deps.gatewayRequest, w.transactionId), stufen, wartefrist(sammeln));
    } catch {
      return null; // Gateway gerade nicht erreichbar — naechster Tick
    }
    const bereits = new Set(w.weitergegeben);
    const fristAbgelaufen = Date.now() > Date.parse(w.bis);
    // „Alle abwarten“ (sammeln): bis zum Abschluss oder zur Frist geht KEINE Firma weiter,
    // danach alle auf einmal: die Folge-Schritte laufen genau einmal ueber die ganze Liste.
    const neu = sammeln && !befund.abgeschlossen && !fristAbgelaufen ? [] : befund.firmen.filter((f) => f.stufenFertig && !bereits.has(f.companyId));
    const offenFirmen = befund.firmen.filter((f) => !f.stufenFertig).length + Math.max(0, befund.gesamt - befund.firmen.length);
    const fertigAnzeige = sammeln ? befund.firmen.filter((f) => f.stufenFertig).length : w.weitergegeben.length;
    if (neu.length === 0 && !befund.abgeschlossen && !fristAbgelaufen) {
      if (w.offen !== offenFirmen || w.fertig !== fertigAnzeige) {
        stored.waiting = { ...w, offen: offenFirmen, fertig: fertigAnzeige };
        this.deps.store.saveExecution(stored);
      }
      return null;
    }
    const items: WorkflowItem[] = neu.map((f, i) => ({
      json: {
        companyId: f.companyId,
        state: f.state,
        vollstaendig: f.vollstaendig,
        fehlgeschlageneStufen: f.fehlgeschlageneStufen,
        fehler: f.fehler,
        wirdWiederholt: f.wiederholungStufen,
        gewarteteStufen: w.stufen,
        transactionId: w.transactionId,
        verarbeitung: { gesamt: befund.gesamt, fertig: befund.profilFertig, fehler: befund.profilFehlgeschlagen, offen: befund.profilOffen, teilfehler: befund.teilfehler },
      },
      pairedItem: { item: i },
    }));
    const weitergegeben = [...bereits, ...neu.map((f) => f.companyId)];
    const fertigJetzt = befund.abgeschlossen || fristAbgelaufen;
    const warten: WorkflowWaiting | null = fertigJetzt ? null : { ...w, weitergegeben, fertig: weitergegeben.length, offen: offenFirmen };
    merkeOffeneFirmen(stored, w.transactionId, offeneFirmenAus(befund, stufen, weitergegeben, fristAbgelaufen));
    const gescheitert = gescheitertText(neu, stufen);
    const hinweisStand = fertigJetzt
      ? fristAbgelaufen && !befund.abgeschlossen
        ? `Frist abgelaufen: ${neu.length} Firmen weitergegeben, ${offenFirmen} bleiben offen — Lauf endet.`
        : `Letzte ${neu.length} Firmen weitergegeben — alle ${befund.gesamt} verarbeitet.`
      : `${neu.length} weitere Firmen weitergegeben, ${offenFirmen} warten noch.`;
    const hinweis = gescheitert ? `${hinweisStand} ${gescheitert}` : hinweisStand;
    // Als erledigt gelten nur Nodes VOR dem Warten-Node; die Folge-Schritte
    // laufen fuer die neuen Firmen erneut (sie haben aus frueheren Durchgaengen
    // bereits Ausgaben, duerfen aber nicht als "fertig" uebersprungen werden).
    const nachfolger = new Set(downstreamNodes(def, w.node).map((n) => n.name));
    const doneOutputs = new Map<string, WorkflowItem[][]>();
    for (const [name, runs] of Object.entries(stored.nodeRuns)) {
      const r = runs.at(-1);
      if (name === w.node || nachfolger.has(name)) continue;
      if (r && (r.status === "success" || r.status === "skipped") && r.output) doneOutputs.set(name, r.output);
    }
    return this.run(def, {
      trigger: stored.trigger,
      dryRun: false,
      ...(stored.scope ? { company: stored.scope } : {}),
      resumeFrom: { execution: stored, doneOutputs },
      continueAt: { node: w.node, items, warten, hinweis },
    });
  }

  private aufraeumenFortsetzen(def: WorkflowDefinition, stored: WorkflowExecution): Promise<WorkflowExecution> {
    return this.run(def, { trigger: stored.trigger, ...(stored.scope ? { company: stored.scope } : {}), resumeFrom: { execution: stored, doneOutputs: new Map() }, nurAufraeumen: true });
  }

  /**
   * Der Lauf ist durch: neu importierte Firmen aufraeumen, sobald alle fertig verarbeitet sind.
   * Rueckgabe: worauf noch gewartet wird, sonst null. Schritte, die es inzwischen im Workflow
   * nicht mehr gibt oder die abgeschaltet sind, werden nicht mehr ausgefuehrt.
   */
  private async aufraeumenAmEnde(ctx: RunContext): Promise<WorkflowWaiting | null> {
    const { execution, def } = ctx;
    const auftraege = (execution.aufraeumen ?? []).filter((a) => def.nodes.some((n) => n.name === a.node && !n.disabled && n.parameters.tool === AUFRAEUMEN_WERKZEUG));
    const importe = execution.importe;
    if (auftraege.length === 0 || execution.dryRun || ctx.depth > 0 || ctx.untilNode) return null;
    const node = auftraege[0]!.node;
    const jetzt = new Date();
    const melde = (name: string, r: Partial<WorkflowNodeRun> & { status: WorkflowNodeRun["status"] }): void => {
      const run: WorkflowNodeRun = { startedAt: jetzt.toISOString(), finishedAt: new Date().toISOString(), inputItems: 0, outputItems: [0], ...r };
      (execution.nodeRuns[name] ??= []).push(run);
      this.deps.emit({ kind: "node-finished", executionId: execution.id, workflowId: def.id, node: name, run });
    };
    if (!importe || importe.vorgaenge.length === 0) {
      melde(node, { status: "success", hinweise: ["In diesem Lauf wurden keine Firmen importiert; nichts aufzuräumen."] });
      return null;
    }
    const seit = execution.waiting?.aufraeumen ? execution.waiting.seit : jetzt.toISOString();
    const bis = execution.waiting?.aufraeumen ? execution.waiting.bis : new Date(jetzt.getTime() + AUFRAEUMEN_FRIST_TAGE * 86_400_000).toISOString();
    const warten = (fertig?: number, offen?: number): WorkflowWaiting => ({ node, transactionId: importe.vorgaenge.at(-1)!.id, stufen: [], weitergegeben: [], seit, bis, aufraeumen: true, ...(fertig !== undefined ? { fertig, offen } : {}) });
    const lage = await withAbort(ctx.signal, vorgangsLage(importe, this.deps.gatewayRequest));
    if (!lage) return warten();
    if (lage.offen > 0 && Date.now() <= Date.parse(bis)) return warten(lage.fertig.size, lage.offen);
    if (!this.deps.aufraeumen) throw new Error("Aufräumen ist hier nicht verfügbar.");
    importe.begonnen = true;
    this.deps.store.saveExecution(execution);
    const ergebnis = await raeumeAuf({ request: this.deps.gatewayRequest, ...this.deps.aufraeumen }, auftraege, importe, lage, def.name, ctx.signal);
    if (!ergebnis) {
      importe.begonnen = false;
      return warten(lage.fertig.size, lage.offen);
    }
    for (const a of auftraege) {
      const zeilen = ergebnis.get(a.node) ?? [];
      const text = aufraeumText(a.aktion, zeilen);
      const fehler = zeilen.filter((z) => z.ergebnis === "fehler");
      const items = zeilen.map((json) => ({ json }));
      const unberuehrt = importe.vorgaenge.some((v) => v.dazu === null) ? ["Bei mindestens einem Import war „Meine Firmen“ vorher nicht lesbar. Diese Firmen bleiben unberührt, weil sie schon vorhanden gewesen sein könnten."] : [];
      melde(a.node, {
        status: fehler.length > 0 && fehler.length === zeilen.length ? "error" : "success",
        inputItems: zeilen.length,
        outputItems: [zeilen.length],
        output: [truncateItems(items)],
        hinweise: [text, ...unberuehrt, ...zeilen.filter((z) => z.grund).slice(0, 20).map((z) => `${z.companyName}: ${z.grund}`)],
        ...(fehler.length > 0 ? { error: `${fehler.length} Firmen ließen sich nicht aufräumen: ${fehler[0]!.grund}` } : {}),
      });
      (ctx.aufgeraeumt ??= []).push(text);
      this.deps.audit({ action: "workflow.aufraeumen", severity: fehler.length > 0 ? "warning" : "info", summary: `Workflow „${def.name}“: ${text}`, metadata: { workflowId: def.id, executionId: execution.id, aktion: a.aktion, firmen: zeilen.filter((z) => z.ergebnis === "erledigt").map((z) => z.companyId).slice(0, 200) } });
    }
    // Die gemerkte Firmenliste wird nicht mehr gebraucht.
    execution.importe = { vorher: null, vorgaenge: importe.vorgaenge.map((v) => ({ id: v.id, dazu: null })) };
    return null;
  }

  /** Schritt neue_firmen_aufraeumen: pruefen, freigeben lassen, vormerken; die Eingabe geht unveraendert weiter. */
  private async aufraeumenBestellen(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[]): Promise<WorkflowItem[]> {
    const tool = this.deps.registry.get(AUFRAEUMEN_WERKZEUG);
    if (!tool) throw new Error(`Tool nicht verfuegbar: ${AUFRAEUMEN_WERKZEUG}`);
    if (ctx.depth > 0) throw new Error("„Neue Firmen aufräumen“ gehört in den Hauptablauf, nicht in einen Sub-Workflow: Erst dort steht fest, dass alle Firmen fertig sind. Importe aus Sub-Workflows zählen im Hauptablauf mit.");
    const args = tool.parseArgs(resolveValue(node.parameters.args ?? {}, this.exprContext(ctx, node, items, 0))) as { aktion: "aussetzen" | "ruhen" | "entfernen"; umfang?: string };
    const nurEingabe = args.umfang === "eingabe";
    if (nurEingabe && this.ohneEingabe(ctx, node, items)) return [];
    const weiter = items.map((it, i) => ({ json: it.json, pairedItem: { item: i } }));
    let auftrag = ctx.execution.aufraeumen?.find((a) => a.node === node.name);
    if (!auftrag) {
      const kind = toolActionKind(AUFRAEUMEN_WERKZEUG);
      const r = (await withAbort(ctx.signal, tool.run(args, this.toolContext(ctx, node, ctx.execution.dryRun ? "none" : this.effectiveLevel(ctx, node, kind), kind, items)))) as { error?: string; vorgemerkt?: boolean; hinweis?: string };
      if (r.error) throw new Error(r.error);
      const run = ctx.execution.nodeRuns[node.name]?.at(-1);
      if (run && r.hinweis) (run.hinweise ??= []).push(r.hinweis);
      if (r.vorgemerkt !== true) return weiter;
      auftrag = { node: node.name, aktion: args.aktion, ...(nurEingabe ? { firmen: [] } : {}) };
      (ctx.execution.aufraeumen ??= []).push(auftrag);
    }
    if (auftrag.firmen) auftrag.firmen = [...new Set([...auftrag.firmen, ...items.map((it) => it.json.companyId).filter((x): x is string => typeof x === "string" && x.length > 0)])];
    return weiter;
  }

  /** Wartenden Lauf abbrechen (kein Prozess aktiv → nur Status setzen). */
  cancelWaiting(stored: WorkflowExecution): WorkflowExecution {
    const ex: WorkflowExecution = { ...stored, status: "cancelled", finishedAt: new Date().toISOString(), error: "Vom Nutzer abgebrochen (waehrend des Wartens).", waiting: undefined };
    this.deps.store.saveExecution(ex);
    this.deps.emit({ kind: "execution-finished", execution: ex });
    return ex;
  }

  runningExecutions(): WorkflowExecution[] {
    return [...this.running.values()].map((r) => r.execution);
  }

  cancel(executionId: string): boolean {
    const r = this.running.get(executionId);
    if (!r) return false;
    r.abort.abort();
    return true;
  }

  /** Freigabe entscheiden (Liste „Offene Freigaben“, Chat, Telegram). */
  resolveApproval(approvalId: string, approved: boolean, note?: string, immer = false): boolean {
    const p = this.pendingApprovals.get(approvalId);
    const list = this.deps.store.listApprovals();
    const idx = list.findIndex((a) => a.id === approvalId);
    // „Immer freigeben“ nur bei Schreib-Schritten, nie bei einem Freigabe-Schritt.
    immer = immer && approved && (p?.approval.immerMoeglich ?? list[idx]?.immerMoeglich) === true;
    if (idx >= 0) {
      list[idx] = { ...list[idx]!, status: approved ? "approved" : "rejected", decidedAt: new Date().toISOString(), ...(note ? { note } : {}), ...(immer ? { immer: true } : {}) };
      this.deps.store.saveApprovals(list);
      this.deps.emit({ kind: "approvals-changed" });
    }
    if (!p) return idx >= 0;
    this.pendingApprovals.delete(approvalId);
    p.resolve({ approved, ...(note ? { note } : {}), ...(immer ? { immer: true } : {}) });
    return true;
  }

  async run(def: WorkflowDefinition, opts: RunOptions): Promise<WorkflowExecution> {
    const depth = opts.depth ?? 0;
    if (depth > MAX_SUBWORKFLOW_DEPTH) throw new Error("Sub-Workflow-Tiefe ueberschritten.");
    const scopePflicht = (def.settings.scope ?? "company") === "company";
    if (scopePflicht && !opts.company?.companyId && !opts.company?.discoveryId) {
      throw new Error(`Workflow „${def.name}“ braucht eine Firma (jeder Lauf bezieht sich auf genau eine Firma).`);
    }
    // Je Firma ein Lauf; parallel fuer verschiedene Firmen erlaubt (max 3).
    const laufend = this.runningExecutions().filter((e) => e.workflowId === def.id);
    if (laufend.some((e) => !opts.company || (e.scope?.companyId === opts.company.companyId && e.scope?.discoveryId === opts.company.discoveryId))) {
      throw new Error(`Workflow „${def.name}“ laeuft fuer diese Firma bereits.`);
    }
    if (laufend.length >= 3) throw new Error(`Workflow „${def.name}“: bereits 3 Laeufe aktiv — bitte warten.`);
    const abort = new AbortController();
    if (opts.signal) opts.signal.addEventListener("abort", () => abort.abort(), { once: true });
    // Zeitlimit des Laufs. Waehrend eine Freigabe wartet, steht die Uhr: Die Freigabe hat ihre
    // eigene Frist (48 Stunden). Vorher brach das Zeitlimit (Standard 60 Minuten) jede Freigabe
    // nach einer Stunde ab (Befund Kartenpruefung 2026-12-05).
    let restMs = def.settings.timeoutMinutes * 60_000;
    let uhrSeit = Date.now();
    let timeout: NodeJS.Timeout | null = setTimeout(() => abort.abort(), restMs);
    const zeitlimit = {
      anhalten: (): void => {
        if (!timeout) return;
        clearTimeout(timeout);
        timeout = null;
        restMs = Math.max(0, restMs - (Date.now() - uhrSeit));
      },
      weiter: (): void => {
        if (timeout || abort.signal.aborted) return;
        uhrSeit = Date.now();
        timeout = setTimeout(() => abort.abort(), restMs);
      },
    };

    const execution: WorkflowExecution = opts.resumeFrom
      ? { ...opts.resumeFrom.execution, status: "running", finishedAt: undefined, error: undefined }
      : {
          id: `ex_${randomUUID().slice(0, 12)}`,
          workflowId: def.id,
          workflowName: def.name,
          workflowVersion: def.version,
          trigger: opts.trigger,
          ...(opts.nachgeholt ? { nachgeholt: opts.nachgeholt } : {}),
          dryRun: opts.dryRun === true,
          ...(opts.company ? { scope: opts.company } : {}),
          status: "running",
          startedAt: new Date().toISOString(),
          nodeRuns: {},
          snapshot: { nodes: def.nodes.map((n) => ({ ...n })), connections: JSON.parse(JSON.stringify(def.connections)) as WorkflowDefinition["connections"] },
        };
    this.running.set(execution.id, { abort, execution });
    this.deps.store.saveExecution(execution);
    this.deps.emit({ kind: "execution-started", execution });
    this.deps.audit({
      action: opts.resumeFrom ? "workflow.run.resume" : "workflow.run.start",
      severity: "info",
      summary: `Workflow „${def.name}“ ${opts.resumeFrom ? "nach Neustart fortgesetzt" : "gestartet"} (${opts.trigger}${execution.dryRun ? ", Trockenlauf" : ""})`,
      metadata: { workflowId: def.id, executionId: execution.id, version: def.version },
    });

    // Raeumt der Ablauf am Ende auf, merkt sich der Lauf ab hier, welche Firmen er selbst bringt.
    if (depth === 0 && !opts.resumeFrom && !execution.dryRun && def.nodes.some((n) => !n.disabled && n.parameters.tool === AUFRAEUMEN_WERKZEUG)) execution.importe = { vorher: null, vorgaenge: [] };

    const state = this.deps.store.getState(def.id);
    const ctx: RunContext = {
      def,
      execution,
      signal: abort.signal,
      nodeOutputs: new Map(),
      herkunft: new Herkunft(),
      state,
      depth,
      mailsSent: 0,
      itemsProduced: 0,
      company: null,
      placeholderCache: new Map(),
      untilNode: opts.untilNode ?? null,
      gestoppt: false,
      stufenFertig: new Set(),
      warten: opts.continueAt?.warten ?? null,
      importe: opts.importe ?? execution.importe ?? null,
      itemKontexte: new Map(),
      itemPlatzhalter: new Map(),
      ohneAngabe: new Map(),
      freigegebeneSchritte: new Set(),
      zeitlimit,
    };
    try {
      const trigger = def.nodes.find((n) => n.type === "trigger");
      if (!trigger) throw new Error("Kein Start-Node.");
      // Firmen-Kontext vollstaendig laden (Stammdaten, Profil, Finanzen, Kontakte, CRM, Radar).
      if (!opts.nurAufraeumen && (opts.company?.companyId || opts.company?.discoveryId)) {
        ctx.company = await withAbort(abort.signal, buildCompanyContext(this.deps.registry, opts.company, this.toolContext(ctx, trigger, "none", "read", [])));
        execution.scope = ctx.company.scope;
        execution.contextQuellen = ctx.company.quellen;
        this.deps.store.saveExecution(execution);
      }
      if (opts.nurAufraeumen) {
        // Alle Schritte sind durch; unten wird nur noch aufgeraeumt.
      } else if (opts.resumeFrom && opts.continueAt) {
        // v0.1.610 — Wartender Lauf: neu fertige Firmen an die Nachfolger des
        // Warten-Nodes geben; alle anderen fertigen Nodes liefern ihre
        // gespeicherten Ausgaben (fuer $('Node')-Bezuege).
        const c = opts.continueAt;
        for (const [name, outs] of opts.resumeFrom.doneOutputs) ctx.nodeOutputs.set(name, outs);
        ctx.nodeOutputs.set(c.node, [c.items]);
        ctx.herkunft.ausGespeichertem(def, ctx.nodeOutputs);
        const now = new Date().toISOString();
        (execution.nodeRuns[c.node] ??= []).push({ startedAt: now, finishedAt: now, status: "success", inputItems: 0, outputItems: [c.items.length], output: [truncateItems(c.items)], hinweise: [c.hinweis] });
        this.deps.emit({ kind: "node-finished", executionId: execution.id, workflowId: def.id, node: c.node, run: execution.nodeRuns[c.node]!.at(-1)! });
        const done = new Map(opts.resumeFrom.doneOutputs);
        done.set(c.node, [[]]); // Warten-Node gilt als erledigt; seine Items kommen ueber die Eintraege
        const entries = (def.connections[c.node]?.main?.[0] ?? []).map((t) => ({ node: t.node, index: t.index, items: c.items }));
        if (c.items.length > 0 && entries.length > 0) {
          await this.runGraph(ctx, new Set(def.nodes.map((n) => n.name)), entries, null, done);
        }
      } else if (opts.resumeFrom) {
        // Fortsetzung: fertige Nodes gelten als erledigt, ihre gespeicherten
        // Ausgaben werden an die Nachfolger geliefert; der unterbrochene Node
        // (Warten) laeuft neu an.
        for (const [name, outs] of opts.resumeFrom.doneOutputs) ctx.nodeOutputs.set(name, outs);
        ctx.herkunft.ausGespeichertem(def, ctx.nodeOutputs);
        await this.runGraph(ctx, new Set(def.nodes.map((n) => n.name)), [], null, opts.resumeFrom.doneOutputs);
      } else {
        const start =
          opts.inputItems && opts.inputItems.length > 0
            ? opts.inputItems
            : [{ json: ctx.company ? { ...ctx.company.scope, ...(ctx.company.json.name ? { name: ctx.company.json.name } : {}) } : {} }];
        await this.runGraph(ctx, new Set(def.nodes.map((n) => n.name)), [{ node: trigger.name, index: 0, items: start }], null);
      }
      if (execution.status === "running" && ctx.warten && !execution.dryRun) {
        execution.status = "waiting";
        execution.waiting = ctx.warten;
      } else if (execution.status === "running") {
        const warten = await this.aufraeumenAmEnde(ctx);
        execution.status = warten ? "waiting" : "success";
        execution.waiting = warten ?? undefined;
      }
    } catch (err) {
      if (abort.signal.aborted && execution.status === "running") {
        execution.status = "cancelled";
        execution.error = "Abgebrochen (Nutzer, Zeitlimit oder App beendet).";
      } else if (execution.status === "running") {
        execution.status = "error";
        execution.error = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      this.running.delete(execution.id);
      if (execution.status !== "waiting") execution.finishedAt = new Date().toISOString();
      else execution.finishedAt = undefined;
      await this.benenneOffene(ctx);
      execution.summary = this.summarize(ctx);
      if (opts.company?.companyId || opts.company?.discoveryId) {
        state.scopeRuns[opts.company.companyId ? `companyId:${opts.company.companyId}` : `discoveryId:${opts.company.discoveryId}`] = execution.startedAt;
      }
      this.deps.store.saveState(def.id, state);
      this.deps.store.saveExecution(execution);
      this.deps.store.pruneExecutions(def.id);
      this.deps.emit({ kind: "execution-finished", execution });
      this.deps.audit({
        action: `workflow.run.${execution.status}`,
        severity: execution.status === "error" ? "error" : execution.status === "cancelled" ? "warning" : "info",
        summary: `Workflow „${def.name}“: ${execution.status} — ${execution.summary}`,
        metadata: { workflowId: def.id, executionId: execution.id, error: execution.error ?? null },
      });
      // W5 — Fehler-Workflow: bei Fehler den hinterlegten Workflow mit Fehler-Item starten.
      if (execution.status === "error" && def.settings.errorWorkflowId && depth === 0 && opts.trigger !== "test") {
        const errDef = this.deps.getDefinition(def.settings.errorWorkflowId);
        if (errDef && errDef.id !== def.id) {
          void this.run(errDef, {
            trigger: "event",
            inputItems: [{ json: { fehler: execution.error, workflowId: def.id, workflowName: def.name, executionId: execution.id, firma: execution.scope ?? null } }],
            company: opts.company,
            depth: 1,
          }).catch(() => {});
        }
      }
      if (def.settings.notifyOnFinish && depth === 0 && opts.trigger !== "test" && execution.status !== "waiting") {
        const verfehlt = zielVerfehltText(execution.status, execution.ziel) ?? (execution.status === "success" ? unvollstaendigKurz(execution.unvollstaendig) : null);
        const gruende = (execution.unvollstaendig ?? []).slice(0, 5).map((f) => `${f.name ?? f.companyId} (${f.stufen.join(", ")}): ${offeneFirmaSatz(f) || "ohne Angabe des Grundes."}`);
        const mailCap = execution.status === "error" && (execution.error ?? "").startsWith(MAIL_CAP_FEHLER);
        this.deps.notify({
          art: execution.status === "error" ? "fehler" : "fertig",
          title: `Workflow „${def.name}“ ${statusText(execution.status)}${verfehlt ? `: ${verfehlt}` : ""}`,
          body: [execution.summary ?? "", ...gruende].filter(Boolean).join("\n"),
          workflowId: def.id,
          executionId: execution.id,
          ...(mailCap ? { dedupKey: `${def.id}:mailcap:${new Date().toISOString().slice(0, 10)}` } : {}),
        });
      }
    }
    return execution;
  }

  // ---- Graph-Ausfuehrung ----------------------------------------------------

  /**
   * Fuehrt den Teilgraphen `allowed` ab den Einstiegs-Zielen aus. Items,
   * die an `collectAt` (Loop-Node) zurueckfliessen, werden gesammelt und
   * zurueckgegeben statt den Node erneut zu starten.
   */
  private async runGraph(
    ctx: RunContext,
    allowed: Set<string>,
    entries: Array<{ node: string; index: number; items: WorkflowItem[] }>,
    collectAt: string | null,
    doneOutputs?: Map<string, WorkflowItem[][]>,
  ): Promise<WorkflowItem[]> {
    const { def } = ctx;
    const byName = new Map(def.nodes.map((n) => [n.name, n]));
    const collected: WorkflowItem[] = [];
    // Eingaenge je Node: index → Items
    const inbox = new Map<string, Map<number, WorkflowItem[]>>();
    // Wie viele Vorgaenger-Kanten muss ein Node abwarten (nur innerhalb `allowed`)?
    const pendingPreds = new Map<string, number>();
    // v0.1.601 — Rueckkanten aus dem Schleifenkoerper zum Loop-Node sind keine
    // Vorgaenger (sonst wartet der Loop-Node ewig auf sich selbst).
    const rueckkanten = new Set<string>();
    for (const n of def.nodes) {
      if (n.type !== "loop" || !allowed.has(n.name)) continue;
      for (const b of this.loopBody(ctx, n.name, allowed)) rueckkanten.add(`${b}→${n.name}`);
    }
    for (const [from, conn] of Object.entries(def.connections)) {
      if (!allowed.has(from) || from === collectAt) continue;
      for (const targets of conn.main ?? []) {
        for (const t of targets ?? []) {
          if (!allowed.has(t.node) || t.node === collectAt) continue;
          if (rueckkanten.has(`${from}→${t.node}`)) continue;
          pendingPreds.set(t.node, (pendingPreds.get(t.node) ?? 0) + 1);
        }
      }
    }
    const deliver = (node: string, index: number, items: WorkflowItem[]): void => {
      if (node === collectAt) {
        collected.push(...items);
        return;
      }
      if (!inbox.has(node)) inbox.set(node, new Map());
      const m = inbox.get(node)!;
      m.set(index, [...(m.get(index) ?? []), ...items]);
      pendingPreds.set(node, (pendingPreds.get(node) ?? 1) - 1);
    };
    for (const e of entries) {
      if (!inbox.has(e.node)) inbox.set(e.node, new Map());
      inbox.get(e.node)!.set(e.index, e.items);
      pendingPreds.set(e.node, 0);
    }
    const done = new Set<string>();
    // v0.1.607 — Fortsetzung nach Neustart: bereits fertige Nodes liefern
    // ihre gespeicherten Ausgaben, ohne erneut zu laufen.
    if (doneOutputs) {
      for (const [name, outputs] of doneOutputs) {
        if (!allowed.has(name)) continue;
        done.add(name);
        outputs.forEach((items, outIdx) => {
          for (const t of def.connections[name]?.main?.[outIdx] ?? []) {
            if (rueckkanten.has(`${name}→${t.node}`) || doneOutputs.has(t.node)) continue;
            deliver(t.node, t.index, items);
          }
        });
      }
    }
    for (;;) {
      if (ctx.signal.aborted) throw new Error("aborted");
      const ready = [...inbox.keys()].filter((n) => !done.has(n) && (pendingPreds.get(n) ?? 0) <= 0);
      if (ready.length === 0) break;
      ready.sort((a, b) => {
        const pa = byName.get(a)!.position, pb = byName.get(b)!.position;
        return pa[1] - pb[1] || pa[0] - pb[0];
      });
      if (ctx.gestoppt) break;
      const name = ready[0]!;
      done.add(name);
      const node = byName.get(name)!;
      const inputs = inbox.get(name)!;
      const inputItems = [...inputs.keys()].sort((a, b) => a - b).flatMap((i) => inputs.get(i) ?? []);
      const outputs = await this.runNode(ctx, node, inputItems, inputs, allowed);
      if (ctx.untilNode === name) {
        ctx.gestoppt = true;
        break;
      }
      // Deaktivierte/uebersprungene Nodes reichen Items durch (Ausgang 0).
      outputs.forEach((items, outIdx) => {
        const targets = def.connections[name]?.main?.[outIdx] ?? [];
        for (const t of targets) {
          if (rueckkanten.has(`${name}→${t.node}`)) continue; // Schleife bedient ihren Koerper selbst
          deliver(t.node, t.index, items);
        }
      });
      // Nodes ohne Eingabe-Items, deren Vorgaenger fertig sind, muessen
      // trotzdem „laufen“ (leer), damit nachfolgende Merges nicht haengen.
      for (const [from, conn] of Object.entries(def.connections)) {
        if (from !== name) continue;
        for (const targets of conn.main ?? []) {
          for (const t of targets ?? []) {
            if (t.node !== collectAt && allowed.has(t.node) && !inbox.has(t.node)) {
              inbox.set(t.node, new Map());
              pendingPreds.set(t.node, (pendingPreds.get(t.node) ?? 1) - 1);
            }
          }
        }
      }
    }
    return collected;
  }

  private async runNode(
    ctx: RunContext,
    node: WorkflowNode,
    inputItems: WorkflowItem[],
    inputsByIndex: Map<number, WorkflowItem[]>,
    allowed: Set<string>,
  ): Promise<WorkflowItem[][]> {
    const { execution } = ctx;
    const run: WorkflowNodeRun = { startedAt: new Date().toISOString(), status: "running", inputItems: inputItems.length, outputItems: [] };
    (execution.nodeRuns[node.name] ??= []).push(run);
    this.deps.emit({ kind: "node-started", executionId: execution.id, workflowId: ctx.def.id, node: node.name });
    let outputs: WorkflowItem[][] = [[]];
    try {
      const pin = ctx.execution.trigger === "test" ? ctx.def.pinData?.[node.name] : undefined;
      if (node.disabled || node.type === "note") {
        outputs = [inputItems];
        run.status = "skipped";
      } else if (pin && pin.length > 0) {
        // W6 — Pin-Daten im Testlauf: gespeicherte Ausgabe statt Ausfuehrung.
        outputs = [pin.map((it, i) => ({ json: it.json, pairedItem: { item: i } }))];
        run.status = "success";
        run.hinweise = ["Pin-Daten verwendet (Testlauf)"];
      } else {
        await this.awaitDependencies(ctx, node, run);
        outputs = await this.withRetry(node, () => this.executeNode(ctx, node, inputItems, inputsByIndex, allowed));
        run.status = "success";
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      run.error = msg;
      run.status = "error";
      const onError = node.onError ?? "stop";
      if (ctx.signal.aborted || msg === "aborted") throw err;
      if (onError === "continue") outputs = [inputItems];
      else if (onError === "errorOutput") outputs = [[], inputItems.map((it, i) => ({ json: { ...it.json, error: msg }, pairedItem: { item: i } }))];
      else {
        run.finishedAt = new Date().toISOString();
        this.deps.emit({ kind: "node-finished", executionId: execution.id, workflowId: ctx.def.id, node: node.name, run });
        throw new Error(`Node „${node.name}“: ${msg}`);
      }
    }
    outputs = ctx.herkunft.merken(node.name, inputItems, outputs);
    ctx.nodeOutputs.set(node.name, outputs);
    run.outputItems = outputs.map((o) => o.length);
    run.output = outputs.map((o) => truncateItems(o));
    run.finishedAt = new Date().toISOString();
    if (node.type === "tool" && run.status === "success" && !execution.dryRun) zielMerken(execution, outputs);
    ctx.itemsProduced += outputs.reduce((s, o) => s + o.length, 0);
    if (!ctx.def.settings.autonomous && ctx.itemsProduced > ctx.def.settings.maxItemsPerRun) {
      throw new Error(`Item-Grenze je Lauf ueberschritten (${ctx.def.settings.maxItemsPerRun}).`);
    }
    this.deps.store.saveExecution(execution);
    this.deps.emit({ kind: "node-finished", executionId: execution.id, workflowId: ctx.def.id, node: node.name, run });
    return outputs;
  }

  private async withRetry(node: WorkflowNode, fn: () => Promise<WorkflowItem[][]>): Promise<WorkflowItem[][]> {
    const tries = node.retryOnFail ? Math.max(1, node.maxTries ?? 3) : 1;
    let lastErr: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (err instanceof Error && (err.message === "aborted" || err.message.startsWith("Freigabe abgelehnt"))) throw err;
        if (i < tries - 1) await sleep((node.waitBetweenTriesSec ?? 5) * 1000);
      }
    }
    throw lastErr;
  }

  /**
   * v0.1.603 — Daten-Abhaengigkeiten: Braucht der Node Daten einer Producer-
   * Stufe (z. B. $kassenbestand → Jahresabschluesse) und steckt die Firma des
   * Laufs noch in einem laufenden Vorgang, wird gewartet, bis diese Stufen im
   * Endzustand sind; danach wird der Firmen-Kontext neu geladen. Ausserhalb
   * eines Vorgangs wird nicht gewartet (fehlende Daten → Fallback).
   */
  private async awaitDependencies(ctx: RunContext, node: WorkflowNode, run: WorkflowNodeRun): Promise<void> {
    const txId = ctx.company?.scope.transactionId;
    const companyId = ctx.company?.scope.companyId;
    if (!txId || !companyId || node.type === "wait") return;
    const reqs = nodeRequirementsMitSub(node, (id) => this.deps.getDefinition(id));
    const offen = reqs.map((r) => r.stage).filter((s) => !ctx.stufenFertig.has(s));
    if (offen.length === 0) return;
    const start = Date.now();
    let gewartet = false;
    for (;;) {
      if (ctx.signal.aborted) throw new Error("aborted");
      let befund: VorgangsBefund;
      try {
        befund = bewertePipeline(await fetchPipeline(this.deps.gatewayRequest, txId), offen as PipelineStage[]);
      } catch {
        return; // Vorgang nicht abrufbar → nicht blockieren, Fallbacks greifen
      }
      const firma = befund.firmen.find((f) => f.companyId === companyId);
      if (!firma) return; // Firma nicht Teil des Vorgangs
      if (firma.stufenFertig || (firma.nurNochWiederholung && Date.now() - start > DEPENDENCY_WAIT_MS)) {
        for (const s of offen) ctx.stufenFertig.add(s);
        if (gewartet && ctx.company) {
          // Kontext neu laden: die gewarteten Daten sind jetzt da (oder endgueltig nicht).
          const trigger = ctx.def.nodes.find((n) => n.type === "trigger") ?? node;
          ctx.company = await withAbort(ctx.signal, buildCompanyContext(this.deps.registry, ctx.company.scope, this.toolContext(ctx, trigger, "none", "read", [])));
          ctx.placeholderCache.clear();
        }
        const fehl = firma.fehlgeschlageneStufen.filter((s) => offen.includes(s));
        (run.hinweise ??= []).push(`Abhaengigkeiten: ${reqs.map((r) => `${STAGE_LABELS[r.stage]} (${r.grund})`).join(", ")}${gewartet ? " — gewartet" : ""}${fehl.length ? `; fehlgeschlagen: ${fehl.map((s) => STAGE_LABELS[s]).join(", ")} → Fallbacks` : ""}`);
        return;
      }
      if (ctx.execution.dryRun) {
        (run.hinweise ??= []).push(`Trockenlauf: ${firma.offeneStufen.map((s) => STAGE_LABELS[s]).join(", ")} noch in Verarbeitung — echter Lauf wartet darauf.`);
        return;
      }
      if (Date.now() - start > DEPENDENCY_WAIT_MS) throw new Error(`Abhaengigkeit nicht erfuellt: ${firma.offeneStufen.map((s) => STAGE_LABELS[s]).join(", ")} nach ${Math.round(DEPENDENCY_WAIT_MS / 3600_000)} h nicht verarbeitet.`);
      gewartet = true;
      await sleep(60_000, ctx.signal);
    }
  }

  private exprContext(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[], itemIndex: number, kontext?: CompanyContext | null): ExpressionContext {
    const item = items[itemIndex] ?? { json: {} };
    const firma = kontext ?? ctx.company;
    return {
      json: item.json,
      itemIndex,
      inputItems: items,
      nodeOutput: (name) => ctx.nodeOutputs.get(name)?.[0],
      pairedItem: (name) => ctx.herkunft.von(name, item),
      vars: Object.fromEntries(Object.entries(ctx.def.variables).map(([k, v]) => [k, v.value])),
      run: { index: 0, executionId: ctx.execution.id, workflowName: ctx.def.name, dryRun: ctx.execution.dryRun },
      ...(firma ? { company: firma.json, contextText: firma.text } : {}),
    };
  }

  /**
   * Semantische Platzhalter ($kassenbestand ?? "…") eines Nodes aus dem
   * Firmen-Kontext befuellen. Ein Modell-Aufruf je Node und Lauf (Cache je
   * Platzhalter-Name ueber alle Nodes des Laufs).
   */
  /**
   * v0.1.625 — Firmen-Kontext fuer ein einzelnes Item (companyId/discoveryId im
   * Item), wenn der Lauf keine feste Firma hat. Vorher lief z. B. ein KI-Node
   * nach dem Warten-Node ohne jeden Kontext ("Keine Angaben verfuegbar").
   */
  private async itemKontext(ctx: RunContext, item: WorkflowItem | undefined): Promise<CompanyContext | null> {
    if (ctx.company) return ctx.company;
    if (!item) return null;
    const scope = scopeAusItem(item, undefined);
    if (!scope?.companyId && !scope?.discoveryId) return null;
    const key = scope.companyId ? `c:${scope.companyId}` : `d:${scope.discoveryId}`;
    if (ctx.itemKontexte.has(key)) return ctx.itemKontexte.get(key) ?? null;
    const trigger = ctx.def.nodes.find((n) => n.type === "trigger") ?? ctx.def.nodes[0]!;
    try {
      const k = await withAbort(ctx.signal, buildCompanyContext(this.deps.registry, scope, this.toolContext(ctx, trigger, "none", "read", [])));
      ctx.itemKontexte.set(key, k);
      return k;
    } catch (err) {
      if (err instanceof Error && err.message === "aborted") throw err;
      ctx.itemKontexte.set(key, null);
      return null;
    }
  }

  /** Platzhalter eines Nodes fuer EIN Item aus dessen Firmen-Kontext fuellen (Cache je Firma). */
  private async fillPlaceholdersForItem(ctx: RunContext, node: WorkflowNode, value: unknown, kontext: CompanyContext | null): Promise<unknown> {
    const refs = findPlaceholders(value);
    if (refs.length === 0) return value;
    const run = ctx.execution.nodeRuns[node.name]?.at(-1);
    const hinweise: string[] = [];
    const key = kontext?.scope.companyId ? `c:${kontext.scope.companyId}` : kontext?.scope.discoveryId ? `d:${kontext.scope.discoveryId}` : "-";
    const cache = ctx.itemPlatzhalter.get(key) ?? {};
    const offen = refs.filter((r) => !(r.name in cache));
    if (offen.length > 0) {
      if (!kontext) {
        for (const r of offen) cache[r.name] = null;
        hinweise.push("Platzhalter ohne Firmen-Kontext fuer dieses Item — nur Fallbacks moeglich.");
      } else {
        const werte = await resolvePlaceholdersWithLlm(this.deps.providers, kontext.text, offen, ctx.signal);
        for (const r of offen) cache[r.name] = werte[r.name] ?? null;
      }
      ctx.itemPlatzhalter.set(key, cache);
    }
    const values: Record<string, unknown> = {};
    for (const r of refs) values[r.name] = cache[r.name] ?? null;
    const out = applyPlaceholders(value, values, hinweise);
    if (run) {
      run.platzhalter = { ...(run.platzhalter ?? {}), [kontext?.scope.companyName ?? kontext?.scope.companyId ?? "item"]: values };
      if (hinweise.length > 0) run.hinweise = [...(run.hinweise ?? []), ...hinweise];
    }
    return out;
  }

  private async fillPlaceholders(ctx: RunContext, node: WorkflowNode, value: unknown): Promise<unknown> {
    const refs = findPlaceholders(value);
    if (refs.length === 0) return value;
    const run = ctx.execution.nodeRuns[node.name]?.at(-1);
    const hinweise: string[] = [];
    const offen = refs.filter((r) => !ctx.placeholderCache.has(r.name));
    if (offen.length > 0) {
      if (!ctx.company) {
        for (const r of offen) ctx.placeholderCache.set(r.name, null);
        hinweise.push("Platzhalter ohne Firmen-Kontext (Lauf ohne Firma) — nur Fallbacks moeglich.");
      } else {
        const werte = await resolvePlaceholdersWithLlm(this.deps.providers, ctx.company.text, offen, ctx.signal);
        for (const r of offen) ctx.placeholderCache.set(r.name, werte[r.name] ?? null);
      }
    }
    const values: Record<string, unknown> = {};
    for (const r of refs) values[r.name] = ctx.placeholderCache.get(r.name) ?? null;
    const out = applyPlaceholders(value, values, hinweise);
    if (run) {
      run.platzhalter = { ...(run.platzhalter ?? {}), ...values };
      if (hinweise.length > 0) run.hinweise = [...(run.hinweise ?? []), ...hinweise];
    }
    return out;
  }

  /** Paired-Item-Kette: Item → Vorgaenger-Item → … bis zum gesuchten Node. */
  private async executeNode(
    ctx: RunContext,
    node: WorkflowNode,
    items: WorkflowItem[],
    inputsByIndex: Map<number, WorkflowItem[]>,
    allowed: Set<string>,
  ): Promise<WorkflowItem[][]> {
    // Semantische Platzhalter in den Parametern dieses Nodes befuellen (je Lauf/Firma).
    // v0.1.625 — Ohne feste Firma, aber mit Firmen-Items (nach Warten-Node/Import):
    // Platzhalter je Item aus dem Kontext DIESER Firma fuellen (siehe itemKontext).
    const perItemKontext = !ctx.company && findPlaceholders(node.parameters).length > 0 && items.some((it) => !!scopeAusItem(it, undefined));
    if (!perItemKontext) node = { ...node, parameters: (await this.fillPlaceholders(ctx, node, node.parameters)) as Record<string, unknown> };
    switch (node.type) {
      case "trigger":
        return [items];
      case "filter": {
        const cond = String(node.parameters.condition ?? "true");
        const aussortiert: Aussortiert[] = [];
        const durchgelassen: Aussortiert[] = [];
        const out = items.filter((it, i) => {
          const ectx = this.exprContext(ctx, node, items, i);
          const bleibt = Boolean(this.evalCondition(cond, ectx));
          // Nichts faellt still heraus: Wer und welche Angabe fehlte, steht im Protokoll und im Ergebnis.
          const fehlt = fehlendeAngaben(cond, ectx).filter((f) => !bleibt || f.ersatz);
          if (!bleibt || fehlt.length > 0) (bleibt ? durchgelassen : aussortiert).push({ wer: this.werIstEintrag(ctx, it, fehlt), fehlt: fehlt.map((f) => f.feld) });
          return bleibt;
        });
        const h = filterHinweise(node.name, items.length, aussortiert, durchgelassen);
        const run = ctx.execution.nodeRuns[node.name]?.at(-1);
        if (run && h.hinweise.length > 0) (run.hinweise ??= []).push(...h.hinweise);
        if (h.zusammenfassung) ctx.ohneAngabe.set(node.name, h.zusammenfassung);
        return [out.map((it, i) => ({ ...it, pairedItem: { item: items.indexOf(it) } })).map((it) => it)];
      }
      case "if": {
        const cond = String(node.parameters.condition ?? "true");
        const yes: WorkflowItem[] = [], no: WorkflowItem[] = [];
        items.forEach((it, i) => (this.evalCondition(cond, this.exprContext(ctx, node, items, i)) ? yes : no).push({ json: it.json, pairedItem: { item: i } }));
        return [yes, no];
      }
      case "switch": {
        const cases = (node.parameters.cases as Array<{ match: string }> | undefined) ?? [];
        const outs: WorkflowItem[][] = cases.map(() => []);
        outs.push([]);
        items.forEach((it, i) => {
          const v = String(resolveValue(String(node.parameters.value ?? ""), this.exprContext(ctx, node, items, i)) ?? "");
          const idx = cases.findIndex((c) => String(c.match) === v);
          outs[idx >= 0 ? idx : cases.length]!.push({ json: it.json, pairedItem: { item: i } });
        });
        return outs;
      }
      case "transform": {
        const fields = (node.parameters.fields as Record<string, unknown> | undefined) ?? {};
        const keepOnly = node.parameters.keepOnly === true;
        const umformen = (it: WorkflowItem, i: number): WorkflowItem => {
          const ectx = this.exprContext(ctx, node, items, i);
          const neu: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(fields)) neu[k] = resolveValue(v, ectx);
          return { json: keepOnly ? neu : { ...it.json, ...neu }, pairedItem: { item: i } };
        };
        // Modus „einmal für alle Items“: EIN Ergebnis aus der ganzen Eingabe (typisch mit
        // $input.all()). Vorher ignorierte der Schritt den Modus und lieferte dieselbe Rechnung je
        // Eingabe-Item: aus 60 Kandidaten wurden 60 gleiche Auswahl-Items, und jeder Folgeschritt
        // waere 60-mal gelaufen (Befund Joyce 2026-12-03, Workflow „Tägliche Vertriebschancen“).
        if (node.mode === "allItems") return [items.length > 0 ? [umformen(items[0]!, 0)] : []];
        return [items.map(umformen)];
      }
      case "loop":
        return this.executeLoop(ctx, node, items, allowed);
      case "merge":
        return [this.executeMerge(node, inputsByIndex)];
      case "wait": {
        // Warten auf Zeit ODER auf den Abschluss eines Vorgangs (Import):
        // "Watcher" — pollt die Firmen des Vorgangs, bis alle im Endzustand sind.
        // v0.1.600 — Parameter des Warten-Nodes sind Expressions
        // ({{ $json.transactionId }}); vorher kam der Text unaufgeloest an.
        const wctx = this.exprContext(ctx, node, items, 0);
        const txRaw = resolveValue(node.parameters.transactionId, wctx);
        const txId = typeof txRaw === "string" && txRaw.trim()
          ? txRaw.trim()
          : items.length > 0 && typeof items[0]!.json.transactionId === "string"
            ? String(items[0]!.json.transactionId)
            : "";
        const txGefordert = typeof node.parameters.transactionId === "string" && node.parameters.transactionId.trim().length > 0;
        // Probelauf bis zum Ende (Joyce 2026-12-04): Der Import wird im Probelauf nur vorgeschaut,
        // es entsteht kein Vorgang. Frueher endete der Test hier, und alles NACH dem Warten (Firmen
        // lesen, bewerten, Mail schreiben) lief zum ersten Mal im Echtlauf. Jetzt geht es mit
        // schon verarbeiteten Firmen aus der eigenen Liste als Stellvertretern weiter, auch wenn
        // die vorigen Schritte gerade nichts geliefert haben.
        if (txGefordert && !txId && ctx.execution.dryRun) {
          const run = ctx.execution.nodeRuns[node.name]?.at(-1);
          const stufen = waitStages(ctx.def, node, (id) => this.deps.getDefinition(id)).stufen;
          const probe = await this.probeFirmen(stufen).catch(() => null);
          if (probe) {
            ctx.probeFirmen = probe.firmen.map((f) => f.companyId);
            if (run)
              (run.hinweise ??= []).push(
                `Trockenlauf: Der Import wird nur vorgeschaut, es gibt also keinen Vorgang, auf den gewartet werden könnte.${items.length === 0 ? " Die vorigen Schritte haben diesmal nichts geliefert; der echte Lauf wäre hier zu Ende." : ""} Damit auch die folgenden Schritte getestet werden, geht es mit ${probe.firmen.length === 1 ? "einer schon verarbeiteten Firma" : `${probe.firmen.length} schon verarbeiteten Firmen`} aus deiner Liste als Stellvertreter weiter (${probe.firmen.map((f) => f.companyId).join(", ")}). Der echte Lauf arbeitet mit den Firmen, die er selbst aufnimmt.`,
              );
            return [
              probe.firmen.map((f, i) => ({
                json: {
                  companyId: f.companyId,
                  state: f.state,
                  vollstaendig: f.vollstaendig,
                  fehlgeschlageneStufen: f.fehlgeschlageneStufen,
                  fehler: f.fehler,
                  gewarteteStufen: stufen,
                  transactionId: probe.transactionId,
                  stellvertreter: true,
                  verarbeitung: { gesamt: probe.firmen.length, fertig: probe.firmen.length, fehler: 0, offen: 0, teilfehler: {}, dryRun: true },
                },
                pairedItem: { item: Math.min(i, Math.max(0, items.length - 1)) },
              })),
            ];
          }
          if (run && items.length > 0) run.error = "Trockenlauf endet hier: Der Vorgang entsteht erst beim echten Import, und in deiner Liste gibt es noch keine fertig verarbeitete Firma, die als Stellvertreter dienen könnte. Die folgenden Schritte wurden nicht getestet.";
          if (items.length > 0) {
            ctx.gestoppt = true;
            return [items];
          }
        }
        if (txGefordert && items.length === 0) {
          // Nichts importiert (z. B. Filter ohne Treffer) → nichts, worauf zu warten waere.
          const run0 = ctx.execution.nodeRuns[node.name]?.at(-1);
          if (run0) (run0.hinweise ??= []).push("Keine Eingabe-Items — kein Vorgang, auf den gewartet werden muesste.");
          return [[]];
        }
        if (!txId && txGefordert) {
          const j = items[0]?.json ?? {};
          // B30: „die besten N“ ohne passenden Treffer im Radar ist ein normaler Ausgang, kein Fehler.
          if (typeof j.gewuenscht === "number" && j.importiert === 0) {
            const run0 = ctx.execution.nodeRuns[node.name]?.at(-1);
            if (run0) (run0.hinweise ??= []).push(`${typeof j.hinweis === "string" ? `${j.hinweis} ` : ""}Es gibt keinen Vorgang, auf den gewartet werden müsste.`);
            return [[]];
          }
          const details = [
            typeof j.importiert === "number" ? `importiert: ${j.importiert}` : null,
            Array.isArray(j.ohneOrt) && j.ohneOrt.length > 0 ? `ohne Ort (nicht importierbar): ${(j.ohneOrt as unknown[]).slice(0, 5).join(", ")}` : null,
            Array.isArray(j.ohneZuordnung) && j.ohneZuordnung.length > 0 ? `ohne passende Register-Firma: ${(j.ohneZuordnung as unknown[]).slice(0, 5).join(", ")}` : null,
            typeof j.error === "string" ? j.error : null,
          ].filter(Boolean);
          throw new Error(`Warten-Node: kein Vorgang vorhanden — der vorige Schritt hat keinen Import gestartet${details.length ? ` (${details.join(" · ")})` : ""}.`);
        }
        if (txId) {
          if (!/^[A-Za-z0-9_-]{8,64}$/.test(txId)) {
            throw new Error(`Warten-Node: „${txId.slice(0, 80)}“ ist keine Vorgangs-ID. Erwartet wird z. B. {{ $json.transactionId }} aus dem Ergebnis von discovery_decide oder import_*.`);
          }
          // v0.1.610 (Operator): Passives Warten. Der Lauf haelt keinen Timer
          // und keinen Prozess: Firmen, deren Stufen fertig sind, gehen SOFORT
          // an die Folge-Schritte; fuer den Rest pausiert der Lauf mit Status
          // "wartet" und wird vom Scheduler im Minutentakt weitergefuehrt
          // (continueWaiting) — auch nach Neustart/Update. Sicherheitsnetz:
          // nach maxDays (Standard 14) geht es mit den fertigen Firmen weiter.
          const w = waitStages(ctx.def, node, (id) => this.deps.getDefinition(id));
          const maxDays = Math.min(60, Math.max(0.01, Number(resolveValue(node.parameters.maxDays, wctx) ?? WAIT_MAX_DAYS_DEFAULT)));
          const run = ctx.execution.nodeRuns[node.name]?.at(-1);
          // „Alle abwarten“: nichts weitergeben, bis der Vorgang abgeschlossen oder die Frist um ist.
          const sammeln = node.parameters.sammeln === true;
          const zuItems = (firmen: VorgangsBefund["firmen"], b: VorgangsBefund, dryRun: boolean): WorkflowItem[] =>
            firmen.map((f, i) => ({
              json: {
                companyId: f.companyId,
                state: f.state,
                vollstaendig: f.vollstaendig,
                fehlgeschlageneStufen: f.fehlgeschlageneStufen,
                fehler: f.fehler,
                wirdWiederholt: f.wiederholungStufen,
                gewarteteStufen: w.stufen,
                transactionId: txId,
                verarbeitung: { gesamt: b.gesamt, fertig: b.profilFertig, fehler: b.profilFehlgeschlagen, offen: b.profilOffen, teilfehler: b.teilfehler, ...(dryRun ? { dryRun: true } : {}) },
              },
              pairedItem: { item: Math.min(i, Math.max(0, items.length - 1)) },
            }));
          let befund: VorgangsBefund;
          try {
            befund = bewertePipeline(await fetchPipeline(this.deps.gatewayRequest, txId), w.stufen, wartefrist(sammeln));
          } catch (err) {
            throw new Error(`Vorgang ${txId} nicht abrufbar: ${err instanceof Error ? err.message : String(err)}`);
          }
          const offene = [...new Set(befund.firmen.flatMap((f) => f.offeneStufen))].map((s) => STAGE_LABELS[s]);
          const gewartet = `Gewartet auf: ${w.stufen.map((s) => STAGE_LABELS[s]).join(", ")}${w.automatisch ? " (automatisch aus den Folge-Schritten)" : ""}`;
          if (ctx.execution.dryRun) {
            if (run) {
              (run.hinweise ??= []).push(gewartet);
              if (!befund.abgeschlossen) run.error = `Trockenlauf: Vorgang noch nicht abgeschlossen (${befund.profilFertig}/${befund.gesamt} Profile fertig${offene.length ? `; offen: ${offene.join(", ")}` : ""}) — Items mit aktuellem Stand weitergegeben.`;
            }
            return [befund.firmen.length > 0 ? zuItems(befund.firmen, befund, true) : items];
          }
          const bereits = new Set(ctx.warten?.node === node.name ? ctx.warten.weitergegeben : []);
          const seit = ctx.warten?.node === node.name ? ctx.warten.seit : new Date().toISOString();
          const bis = ctx.warten?.node === node.name ? ctx.warten.bis : new Date(Date.parse(seit) + maxDays * 86_400_000).toISOString();
          const fristAbgelaufen = Date.now() > Date.parse(bis);
          const neu = sammeln && !befund.abgeschlossen && !fristAbgelaufen ? [] : befund.firmen.filter((f) => f.stufenFertig && !bereits.has(f.companyId));
          const weitergegeben = [...bereits, ...neu.map((f) => f.companyId)];
          const offenFirmen = befund.firmen.filter((f) => !f.stufenFertig).length + Math.max(0, befund.gesamt - befund.firmen.length);
          const gescheitert = gescheitertText(neu, w.stufen);
          if (run && gescheitert) (run.hinweise ??= []).push(gescheitert);
          merkeOffeneFirmen(ctx.execution, txId, offeneFirmenAus(befund, w.stufen, weitergegeben, fristAbgelaufen));
          if (befund.abgeschlossen || fristAbgelaufen) {
            ctx.warten = null;
            if (run) (run.hinweise ??= []).push(gewartet, fristAbgelaufen && !befund.abgeschlossen ? `Frist von ${maxDays} Tagen abgelaufen: ${offenFirmen} Firmen offen — Lauf endet mit den fertigen Firmen.` : `Alle ${befund.gesamt} Firmen verarbeitet.`);
            return [zuItems(neu, befund, false)];
          }
          const fertigBisher = sammeln ? befund.firmen.filter((f) => f.stufenFertig).length : weitergegeben.length;
          ctx.warten = { node: node.name, transactionId: txId, stufen: w.stufen, weitergegeben, seit, bis, fertig: fertigBisher, offen: offenFirmen };
          if (run)
            (run.hinweise ??= []).push(
              gewartet,
              sammeln
                ? `Alle abwarten: ${fertigBisher} Firmen fertig, ${offenFirmen} warten noch${offene.length ? ` (${offene.join(", ")})` : ""} — es geht erst weiter, wenn alle fertig sind; der Lauf pausiert und wird automatisch fortgesetzt.`
                : `${neu.length} Firmen jetzt weitergegeben, ${offenFirmen} warten noch${offene.length ? ` (${offene.join(", ")})` : ""} — Lauf pausiert und wird automatisch fortgesetzt.`,
            );
          return [zuItems(neu, befund, false)];
        }
        const minutes = Math.min(10080, Math.max(0, Number(resolveValue(node.parameters.minutes, wctx) ?? 0)));
        // Umsetzungskatalog 2026-12-13 (B5): Auf einem Zweig, der in diesem Lauf nicht dran ist,
        // kommt nichts an. Vorher schlief der Schritt trotzdem die volle Zeit (bis zu 7 Tage) und
        // hielt den ganzen Lauf auf.
        if (minutes > 0 && this.ohneEingabe(ctx, node, items)) return [[]];
        if (minutes > 0) await sleep(minutes * 60_000, ctx.signal);
        return [items];
      }
      case "stop": {
        // Umsetzungskatalog 2026-12-13 (B5, PM-2026-0069): Schritte ohne Eingabe „laufen“ leer,
        // damit Merges nicht haengen. „Abbrechen“ warf dabei immer, auch hinter einem if/switch/
        // filter, dessen Zweig in diesem Lauf leer blieb, und brach so jeden Lauf ab. Abgebrochen
        // wird nur noch, wenn wirklich ein Eintrag hier ankommt.
        if (items.length === 0) {
          const run = ctx.execution.nodeRuns[node.name]?.at(-1);
          if (run) (run.hinweise ??= []).push("Keine Eingabe-Items: Dieser Zweig war in diesem Lauf nicht dran, der Abbruch wurde nicht ausgelöst. Schritt übersprungen.");
          return [[]];
        }
        const msg = String(resolveValue(String(node.parameters.message ?? "Abgebrochen."), this.exprContext(ctx, node, items, 0)));
        throw new Error(msg);
      }
      case "human":
        return [await this.executeHuman(ctx, node, items)];
      case "ai":
        return [await this.executeAi(ctx, node, items)];
      case "subworkflow": {
        // Prime/Sub-Muster (Operator 2026-09-09): Der Prime-Workflow ist eine
        // Schleife ueber Firmen (Items mit companyId/discoveryId); je Item
        // startet der Sub-Workflow mit EIGENEM Firmenkontext. allItems =
        // einmal mit allen Items (Firma des uebergeordneten Laufs).
        // B5: ohne Eingabe kein Sub-Lauf (im Modus „einmal fuer alle“ lief er sonst mit leerer Liste).
        if (this.ohneEingabe(ctx, node, items)) return [[]];
        const sub = this.deps.getDefinition(String(node.parameters.workflowId));
        if (!sub) throw new Error("Sub-Workflow nicht gefunden.");
        const perItem = (node.mode ?? "perItem") === "perItem";
        const gruppen: Array<{ items: WorkflowItem[]; company: CompanyScope | undefined; pairedIndex: number }> = perItem
          ? items.map((it, i) => ({ items: [it], company: scopeAusItem(it, ctx.company?.scope), pairedIndex: i }))
          : [{ items, company: ctx.company?.scope, pairedIndex: 0 }];
        const out: WorkflowItem[] = [];
        const fehler: string[] = [];
        for (const g of gruppen) {
          if (ctx.signal.aborted) throw new Error("aborted");
          try {
            const ex = await this.run(sub, { trigger: ctx.execution.trigger, dryRun: ctx.execution.dryRun, inputItems: g.items, signal: ctx.signal, depth: ctx.depth + 1, company: g.company, ...(ctx.importe ? { importe: ctx.importe } : {}) });
            if (ex.status !== "success") throw new Error(`${ex.status}${ex.error ? ` — ${ex.error}` : ""}`);
            const last = Object.values(ex.nodeRuns).at(-1)?.at(-1)?.output?.[0] ?? [];
            out.push({ json: { subExecutionId: ex.id, status: ex.status, firma: ex.scope ?? null, summary: ex.summary ?? null, ergebnis: last.slice(0, 20).map((i) => i.json) }, pairedItem: { item: g.pairedIndex } });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (msg === "aborted") throw err;
            fehler.push(`${g.company?.companyName ?? g.company?.companyId ?? g.company?.discoveryId ?? `Item ${g.pairedIndex + 1}`}: ${msg}`);
            out.push({ json: { status: "error", firma: g.company ?? null, error: msg }, pairedItem: { item: g.pairedIndex } });
          }
        }
        if (fehler.length > 0) {
          const run = ctx.execution.nodeRuns[node.name]?.at(-1);
          if (run) run.hinweise = [...(run.hinweise ?? []), ...fehler.slice(0, 20)];
          if (fehler.length === gruppen.length) throw new Error(`Sub-Workflow „${sub.name}“ ist fuer alle ${gruppen.length} Firmen gescheitert: ${fehler[0]}`);
        }
        return [out];
      }
      case "tool":
        return [await this.executeTool(ctx, node, items)];
      default:
        throw new Error(`Node-Typ nicht unterstuetzt: ${node.type}`);
    }
  }

  /** Name eines Eintrags: aus ihm selbst, sonst aus dem Schritt, den die Bedingung liest, sonst aus einem frueheren. */
  private werIstEintrag(ctx: RunContext, it: WorkflowItem, fehlt: ReadonlyArray<{ schritt: string | null }>): string {
    const eigen = werIst(it.json);
    if (eigen && eigen !== it.json.companyId) return eigen;
    const kette = [...ctx.herkunft.kette(it)];
    const gelesen = kette.filter((k) => fehlt.some((f) => f.schritt === k.schritt));
    for (const { item } of [...gelesen, ...kette]) {
      const w = werIst(item.json);
      if (w && w !== item.json.companyId) return w;
    }
    return eigen;
  }

  private evalCondition(cond: string, ectx: ExpressionContext): unknown {
    const m = /^\s*\{\{([\s\S]*)\}\}\s*$/.exec(cond);
    return evaluate(m ? m[1]! : cond, ectx);
  }

  private executeMerge(node: WorkflowNode, inputs: Map<number, WorkflowItem[]>): WorkflowItem[] {
    const mode = node.parameters.mode === "byKey" ? "byKey" : "append";
    const idx = [...inputs.keys()].sort((a, b) => a - b);
    if (mode === "append") return idx.flatMap((i) => inputs.get(i) ?? []);
    const key = String(node.parameters.key ?? "id");
    const a = inputs.get(idx[0] ?? 0) ?? [];
    const b = idx.slice(1).flatMap((i) => inputs.get(i) ?? []);
    const byKey = new Map(b.map((it) => [String(it.json[key] ?? ""), it.json]));
    return a.map((it, i) => ({ json: { ...it.json, ...(byKey.get(String(it.json[key] ?? "")) ?? {}) }, pairedItem: { item: i } }));
  }

  /** Schleifenkoerper: von Ausgang 0 des Loop-Nodes erreichbar, bis zurueck zum Loop-Node. */
  private loopBody(ctx: RunContext, loopName: string, allowed: Set<string>): Set<string> {
    const body = new Set<string>();
    const stack = (ctx.def.connections[loopName]?.main?.[0] ?? []).map((t) => t.node);
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (n === loopName || body.has(n) || !allowed.has(n)) continue;
      body.add(n);
      for (const targets of ctx.def.connections[n]?.main ?? []) for (const t of targets ?? []) stack.push(t.node);
    }
    return body;
  }

  private async executeLoop(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[], allowed: Set<string>): Promise<WorkflowItem[][]> {
    const size = Math.max(1, Number(node.parameters.batchSize ?? 10));
    const body = this.loopBody(ctx, node.name, allowed);
    const doneItems: WorkflowItem[] = [];
    for (let i = 0; i < items.length; i += size) {
      if (ctx.signal.aborted) throw new Error("aborted");
      const [batch] = ctx.herkunft.merken(node.name, items, [items.slice(i, i + size).map((it, j) => ({ json: it.json, pairedItem: { item: i + j } }))]) as [WorkflowItem[]];
      const entries = (ctx.def.connections[node.name]?.main?.[0] ?? []).map((t) => ({ node: t.node, index: t.index, items: batch }));
      if (entries.length === 0) {
        doneItems.push(...batch);
        continue;
      }
      const returned = await this.runGraph(ctx, body, entries, node.name);
      doneItems.push(...(returned.length > 0 ? returned : batch));
    }
    // Ausgang 0 (loop) wurde intern bedient; nach aussen nur „done“.
    return [[], doneItems];
  }

  /**
   * Stellvertreter fuer den Probelauf: bis zu zwei Firmen aus den juengsten eigenen Vorgaengen,
   * deren geforderte Stufen fertig sind und deren Profil gelungen ist. Nur lesend.
   */
  private async probeFirmen(stufen: PipelineStage[]): Promise<{ transactionId: string; firmen: VorgangsBefund["firmen"] } | null> {
    const liste = await this.deps.gatewayRequest<{ items?: Array<{ id?: string; transactionId?: string }> }>("/v1/transactions?page=1&pageSize=6");
    for (const t of liste?.items ?? []) {
      const id = t.id ?? t.transactionId;
      if (!id) continue;
      try {
        const befund = bewertePipeline(await fetchPipeline(this.deps.gatewayRequest, id), stufen, { fristMs: 0 });
        const fertig = befund.firmen.filter((f) => f.stufenFertig && f.state === "completed");
        if (fertig.length > 0) return { transactionId: id, firmen: fertig.slice(0, PROBE_FIRMEN) };
      } catch {
        // Vorgang nicht lesbar: den naechsten versuchen
      }
    }
    return null;
  }

  private async executeHuman(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[]): Promise<WorkflowItem[]> {
    if (items.length === 0) return items;
    if (ctx.execution.dryRun) return items;
    const prompt = String(resolveValue(String(node.parameters.prompt ?? "Freigabe noetig"), this.exprContext(ctx, node, items, 0)));
    const r = await this.requestApproval(ctx, node.name, prompt, items, (node.parameters.previewFields as string[] | undefined) ?? []);
    if (!r.approved) throw new Error(`Freigabe abgelehnt${r.note ? `: ${r.note}` : ""}`);
    return items;
  }

  private async requestApproval(ctx: RunContext, nodeName: string, prompt: string, items: WorkflowItem[], previewFields: string[], immerMoeglich = false): Promise<{ approved: boolean; note?: string; immer?: boolean }> {
    const approval: WorkflowApproval = {
      id: `ap_${randomUUID().slice(0, 10)}`,
      executionId: ctx.execution.id,
      workflowId: ctx.def.id,
      workflowName: ctx.def.name,
      nodeName,
      prompt,
      items: truncateItems(items.map((it) => ({ json: previewFields.length > 0 ? pick(it.json, previewFields) : it.json })), 50),
      createdAt: new Date().toISOString(),
      status: "open",
      ...(immerMoeglich ? { immerMoeglich: true } : {}),
    };
    const list = this.deps.store.listApprovals();
    list.push(approval);
    this.deps.store.saveApprovals(list);
    ctx.execution.status = "paused";
    ctx.execution.pausedAt = { node: nodeName, reason: "confirmation", approvalId: approval.id };
    const run = ctx.execution.nodeRuns[nodeName]?.at(-1);
    if (run) run.status = "paused";
    this.deps.store.saveExecution(ctx.execution);
    this.deps.emit({ kind: "approval-open", approval });
    this.deps.notify({
      art: "freigabe",
      title: `Workflow „${ctx.def.name}“ wartet auf Freigabe`,
      body: `${prompt}\nPer Telegram: /ja ${approval.id}${immerMoeglich ? `, /immer ${approval.id} (Schritt künftig ohne Rückfrage)` : ""} oder /nein ${approval.id}`,
      workflowId: ctx.def.id,
      executionId: ctx.execution.id,
      approvalId: approval.id,
    });
    this.deps.audit({ action: "workflow.approval.open", severity: "info", summary: `Freigabe offen: ${prompt}`, metadata: { workflowId: ctx.def.id, executionId: ctx.execution.id, approvalId: approval.id, items: items.length } });
    ctx.zeitlimit?.anhalten();
    const result = await new Promise<{ approved: boolean; note?: string; immer?: boolean }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(approval.id);
        const l = this.deps.store.listApprovals();
        const i = l.findIndex((a) => a.id === approval.id);
        if (i >= 0) {
          l[i] = { ...l[i]!, status: "expired", decidedAt: new Date().toISOString() };
          this.deps.store.saveApprovals(l);
        }
        // Eine verfallene Freigabe meldete sich bisher nicht ab: Zaehler und Heute-Liste
        // zeigten sie weiter als offen (docs/PLAN_DASHBOARD.md, H4).
        this.deps.emit({ kind: "approvals-changed" });
        reject(new Error("Freigabe abgelehnt: keine Entscheidung innerhalb von 48 Stunden"));
      }, APPROVAL_TIMEOUT_MS);
      const onAbort = (): void => {
        clearTimeout(timer);
        this.pendingApprovals.delete(approval.id);
        reject(new Error("aborted"));
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });
      this.pendingApprovals.set(approval.id, {
        approval,
        resolve: (r) => {
          clearTimeout(timer);
          ctx.signal.removeEventListener("abort", onAbort);
          resolve(r);
        },
      });
    });
    ctx.zeitlimit?.weiter();
    ctx.execution.status = "running";
    delete ctx.execution.pausedAt;
    this.deps.audit({ action: result.approved ? "workflow.approval.approved" : "workflow.approval.rejected", severity: "info", summary: `Freigabe ${result.approved ? "erteilt" : "abgelehnt"}: ${prompt}`, metadata: { workflowId: ctx.def.id, executionId: ctx.execution.id, approvalId: approval.id } });
    return result;
  }

  /** „Immer freigeben“: Schritt in der gespeicherten Definition freigeben (confirmed). */
  private schrittDauerhaftFreigeben(ctx: RunContext, nodeName: string): void {
    const def = this.deps.store.get(ctx.def.id);
    if (def) {
      const nodes = def.nodes.map((n) => (n.name === nodeName ? { ...n, confirmed: true } : n));
      this.deps.store.save({ ...def, nodes }, { createdBy: def.createdBy });
    }
    for (const n of ctx.def.nodes) if (n.name === nodeName) n.confirmed = true;
    this.deps.audit({ action: "workflow.schritt.immer", severity: "info", summary: `Schritt „${nodeName}“ in „${ctx.def.name}“ dauerhaft freigegeben`, metadata: { workflowId: ctx.def.id, executionId: ctx.execution.id, node: nodeName } });
  }

  private async executeAi(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[]): Promise<WorkflowItem[]> {
    if (this.ohneEingabe(ctx, node, items)) return [];
    if (!this.deps.providers.getStatus().ready) throw new Error("Kein Hintergrund-Modell bereit (API-Schluessel, ChatGPT-Abo oder lokales Modell noetig).");
    const systemBasis = String(node.parameters.system ?? "Du bist ein praeziser Assistent fuer B2B-Vertrieb. Antworte NUR mit JSON nach dem vorgegebenen Schema.");
    const systemFuer = (k: CompanyContext | null): string =>
      systemBasis + (k ? `\n\nVollstaendiger Kontext der Firma, um die es in diesem Lauf geht (nur daraus schoepfen, nichts erfinden):\n${k.text.slice(0, 40_000)}` : "");
    const schema = (node.parameters.outputSchema as Record<string, unknown> | undefined) ?? {};
    const required = ((schema as { required?: string[] }).required ?? []) as string[];
    const out: WorkflowItem[] = [];
    const modelOverride = this.deps.providers.getProducerModelOverride();
    let ohneKontext = 0;
    // Modus „einmal für alle Items“: EIN Aufruf ueber die ganze Eingabe ($input.all()), EIN
    // Ergebnis. Vorher lief der Schritt je Item (PM-2026-0067: drei Tagesberichte statt einem).
    if (node.mode === "allItems") {
      const kontext = ctx.company ?? null;
      const prompt = String(resolveValue(String(node.parameters.prompt ?? ""), this.exprContext(ctx, node, items, 0, kontext)));
      let parsed: Record<string, unknown> | null = null;
      let lastRaw = "";
      for (let versuch = 0; versuch < 3 && !parsed; versuch++) {
        const reparatur = versuch > 0 ? `\n\nDeine vorige Antwort war kein gueltiges JSON nach Schema (fehlend: ${required.join(", ") || "Struktur"}). Antworte NUR mit JSON.` : "";
        const raw = await streamToText(this.deps.providers, buildMessages(`${systemFuer(kontext)}\n\nSchema: ${JSON.stringify(schema)}`, prompt + reparatur, "wf-ai"), { timeoutMs: 120_000, signal: ctx.signal, ...(modelOverride ? { modelOverride } : {}) });
        lastRaw = raw;
        const obj = parseJsonObject(raw);
        if (obj && typeof obj === "object" && required.every((k) => (obj as Record<string, unknown>)[k] !== undefined)) parsed = obj as Record<string, unknown>;
      }
      if (!parsed) throw new Error(`KI-Schritt lieferte kein gueltiges JSON: ${lastRaw.slice(0, 200)}`);
      return [{ json: parsed, pairedItem: { item: 0 } }];
    }
    for (let i = 0; i < items.length; i++) {
      if (ctx.signal.aborted) throw new Error("aborted");
      // v0.1.625 — Kontext je Item (Firma aus dem Item), wenn der Lauf keine feste Firma hat.
      const kontext = await this.itemKontext(ctx, items[i]);
      if (!kontext) ohneKontext++;
      const params = ctx.company ? node.parameters : ((await this.fillPlaceholdersForItem(ctx, node, node.parameters, kontext)) as Record<string, unknown>);
      const system = systemFuer(kontext);
      const prompt = String(resolveValue(String(params.prompt ?? ""), this.exprContext(ctx, node, items, i, kontext)));
      let parsed: Record<string, unknown> | null = null;
      let lastRaw = "";
      for (let versuch = 0; versuch < 3 && !parsed; versuch++) {
        const reparatur = versuch > 0 ? `\n\nDeine vorige Antwort war kein gueltiges JSON nach Schema (fehlend: ${required.filter((k) => !(parsed ?? {})[k]).join(", ") || "Struktur"}). Antworte NUR mit JSON.` : "";
        const raw = await streamToText(this.deps.providers, buildMessages(`${system}\n\nSchema: ${JSON.stringify(schema)}`, prompt + reparatur, "wf-ai"), { timeoutMs: 120_000, signal: ctx.signal, ...(modelOverride ? { modelOverride } : {}) });
        lastRaw = raw;
        const obj = parseJsonObject(raw);
        if (obj && typeof obj === "object" && required.every((k) => (obj as Record<string, unknown>)[k] !== undefined)) parsed = obj as Record<string, unknown>;
      }
      if (!parsed) throw new Error(`KI-Schritt lieferte kein gueltiges JSON: ${lastRaw.slice(0, 200)}`);
      out.push({ json: { ...items[i]!.json, ...(kontext?.json.name && !items[i]!.json.name ? { name: kontext.json.name } : {}), ...parsed }, pairedItem: { item: i } });
    }
    if (ohneKontext > 0 && !ctx.company) {
      const run = ctx.execution.nodeRuns[node.name]?.at(-1);
      if (run) (run.hinweise ??= []).push(`${ohneKontext} von ${items.length} Items ohne Firmen-Kontext (kein companyId/discoveryId im Item) — KI-Schritt lief ohne Firmendaten.`);
    }
    return out;
  }

  /** v0.1.615 — Ohne Eingabe-Items laeuft ein Tool-/KI-Node nicht (wie in n8n): kein Aufruf mit leeren Argumenten. */
  private ohneEingabe(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[]): boolean {
    if (items.length > 0) return false;
    const run = ctx.execution.nodeRuns[node.name]?.at(-1);
    if (run) (run.hinweise ??= []).push("Keine Eingabe-Items — Schritt uebersprungen.");
    return true;
  }

  private async executeTool(ctx: RunContext, node: WorkflowNode, items: WorkflowItem[]): Promise<WorkflowItem[]> {
    const toolName = String(node.parameters.tool ?? "");
    if (toolName === AUFRAEUMEN_WERKZEUG) return this.aufraeumenBestellen(ctx, node, items);
    if (this.ohneEingabe(ctx, node, items)) return [];
    if (!isToolAllowedInWorkflows(toolName)) throw new Error(`Tool nicht fuer Workflows freigegeben: ${toolName}`);
    const tool = this.deps.registry.get(toolName);
    if (!tool) throw new Error(`Tool nicht verfuegbar: ${toolName} (abgeschaltet oder unbekannt)`);
    const kind = toolActionKind(toolName);
    const argsTemplate = node.parameters.args ?? {};
    const mode = node.mode ?? "perItem";
    const outputPath = typeof node.parameters.outputPath === "string" ? node.parameters.outputPath : undefined;
    const itemKey = typeof node.parameters.itemKey === "string" ? node.parameters.itemKey : undefined;
    // Umsetzungskatalog B4: heute_vormerken erkennt Doppel selbst (je Person und Firma); die Sperre
    // am ersten Schluessel des Items (companyId) liesse sonst nur eine Person je Firma durch.
    const skipProcessed = kind !== "read" && (prueftDoppelSelbst(toolName) ? node.parameters.skipProcessed === true : node.parameters.skipProcessed !== false);
    const processed = new Set(ctx.state.processedKeys[node.name] ?? []);
    /** Stand vor diesem Lauf: Frueher sperrte allein die Firma, diese Sperren gelten weiter. */
    const vorher = new Set(processed);
    // Raeumt der Lauf am Ende auf: den Stand von „Meine Firmen“ vor diesem Import festhalten.
    const importe = !ctx.execution.dryRun && bringtFirmen(toolName) ? ctx.importe : null;
    // Nach einer Freigabe und bei langen Schritten neu: Dazwischen kann der Nutzer selbst Firmen aufnehmen.
    let dazu: string[] | null = null;
    let dazuAm = 0;
    const bestand = async (): Promise<void> => {
      dazu = await withAbort(ctx.signal, bestandMerken(importe!, this.deps.gatewayRequest));
      dazuAm = Date.now();
    };

    // Vollmacht fuer Schreib-Nodes.
    const level = this.effectiveLevel(ctx, node, kind);
    const ausgelassen: Uebersprungen[] = [];
    const isMail = toolName === "mail_send" || toolName === "mail_reply" || toolName === "mail_forward";

    const runOnce = async (ectx: ExpressionContext, pairedIndex: number, keyValue: string | null, argsVorlage: unknown = argsTemplate): Promise<WorkflowItem[]> => {
      const args = resolveValue(argsVorlage, ectx);
      if (ctx.execution.dryRun && kind !== "read") {
        // Werkzeuge mit echter Vorschau (heute_vormerken) laufen im Trockenlauf und schreiben dabei
        // nichts; sie zeigen, was der echte Lauf taete (angelegt, aufgefrischt, uebersprungen).
        if (liefertVorschau(toolName)) {
          let vorschau: unknown;
          try {
            vorschau = await withAbort(ctx.signal, tool.run(tool.parseArgs(args), this.toolContext(ctx, node, "none", kind, [])));
          } catch (err) {
            if (err instanceof Error && err.message === "aborted") throw err;
            vorschau = { error: err instanceof Error ? err.message : String(err) };
          }
          ausgelassen.push(...uebersprungeneAus(vorschau));
          return [{ json: { dryRun: true, tool: toolName, args: args as Record<string, unknown>, vorschau, ...(keyValue ? { key: keyValue } : {}) }, pairedItem: { item: pairedIndex } }];
        }
        return [{ json: { dryRun: true, tool: toolName, args: args as Record<string, unknown>, ...(keyValue ? { key: keyValue } : {}) }, pairedItem: { item: pairedIndex } }];
      }
      if (isMail) {
        const today = new Date().toISOString().slice(0, 10);
        if (ctx.state.mailsToday.day !== today) ctx.state.mailsToday = { day: today, count: 0 };
        if (!ctx.def.settings.autonomous && ctx.def.settings.maxMailsPerDay > 0 && ctx.state.mailsToday.count >= ctx.def.settings.maxMailsPerDay) {
          throw new Error(`${MAIL_CAP_FEHLER} (${ctx.def.settings.maxMailsPerDay} je Tag). Die Grenze steht in den Einstellungen dieses Workflows unter „Mails je Tag höchstens“ (im Chat: settings.maxMailsPerDay); 0 = keine Grenze. Weitere Mails gehen erst morgen wieder raus.`);
        }
      }
      const parsed = tool.parseArgs(args);
      // Vorschau der Freigabe: alle Eintraege des Schritts, die Freigabe gilt fuer alle.
      // Bei strengem Versand nur der eine Eintrag, um den es geht.
      const vorschau = !versandStreng(toolName) && ectx.inputItems.length > 0 ? ectx.inputItems : [{ json: ectx.json }];
      if (importe && Date.now() - dazuAm > BESTAND_ALT_MS) await bestand();
      let result: unknown;
      try {
        // Im Trockenlauf ohne Vollmacht: Jede Schreib-Bestaetigung des Werkzeugs geht an die Bruecke,
        // und die sagt ab (auch bei Werkzeugen, die der Katalog als lesend fuehrt).
        result = await withAbort(ctx.signal, tool.run(parsed, this.toolContext(ctx, node, ctx.execution.dryRun ? "none" : level, kind, vorschau, importe ? bestand : undefined)));
      } catch (err) {
        if (ctx.execution.dryRun && err instanceof Error && err.message === TROCKENLAUF_OHNE_SCHREIBEN) {
          return [{ json: { dryRun: true, tool: toolName, args: args as Record<string, unknown>, hinweis: TROCKENLAUF_OHNE_SCHREIBEN, ...(keyValue ? { key: keyValue } : {}) }, pairedItem: { item: pairedIndex } }];
        }
        throw err;
      }
      if (isMail) {
        ctx.state.mailsToday.count++;
        ctx.mailsSent++;
      }
      // Vor der Fehlerpruefung: Auch ein Teilerfolg kann schon Firmen gebracht haben.
      if (importe) for (const id of vorgaengeAus(result)) if (!importe.vorgaenge.some((v) => v.id === id)) importe.vorgaenge.push({ id, dazu });
      if (result && typeof result === "object" && !Array.isArray(result) && typeof (result as { error?: unknown }).error === "string") {
        throw new Error(String((result as { error: string }).error));
      }
      if (keyValue) processed.add(keyValue);
      const run = ctx.execution.nodeRuns[node.name]?.at(-1);
      ausgelassen.push(...uebersprungeneAus(result));
      const diag: string[] = [];
      const out = resultToItems(result, outputPath, pairedIndex, diag, istEinEintrag(toolName));
      merkeErgebnisFelder(toolName, out);
      if (run) {
        run.toolCalls = (run.toolCalls ?? 0) + 1;
        // v0.1.623 — Ergebnis-Form immer protokollieren (Diagnose bei 0 Items).
        if (mode === "allItems" || pairedIndex === 0) {
          const form = result && typeof result === "object" && !Array.isArray(result)
            ? Object.entries(result as Record<string, unknown>).map(([k, v]) => (Array.isArray(v) ? `${k} (${v.length})` : k)).join(", ")
            : Array.isArray(result) ? `Liste (${result.length})` : typeof result;
          (run.hinweise ??= []).push(`${toolName} → ${out.length} Items · Ergebnis: ${form}${outputPath ? ` · outputPath „${outputPath}“` : ""}`);
        }
        if (diag.length) run.hinweise!.push(...diag);
      }
      return out;
    };

    let out: WorkflowItem[] = [];
    if (mode === "allItems") {
      const ectx = this.exprContext(ctx, node, items, 0);
      out = await runOnce(ectx, 0, null);
    } else {
      const schonFertig: string[] = [];
      for (let i = 0; i < items.length; i++) {
        if (ctx.signal.aborted) throw new Error("aborted");
        const fuer = skipProcessed ? itemKeyOf(items[i]!, itemKey) : null;
        const key = fuer && !itemKey ? mitPerson(fuer, ctx.herkunft, items[i]!) : fuer;
        if (key && (processed.has(key) || vorher.has(fuer!))) {
          schonFertig.push(this.werIstEintrag(ctx, items[i]!, []));
          continue;
        }
        // v0.1.625 — je Item: Firmen-Kontext aus dem Item ($company, Platzhalter), wenn der Lauf keine feste Firma hat.
        const kontext = ctx.company ? ctx.company : await this.itemKontext(ctx, items[i]);
        const argsJeItem = ctx.company || !kontext ? argsTemplate : await this.fillPlaceholdersForItem(ctx, node, argsTemplate, kontext);
        const ergebnis = await runOnce(this.exprContext(ctx, node, items, i, kontext), i, key, argsJeItem);
        // Firmen-Kennung des Eingabe-Items weitertragen, wenn das Ergebnis selbst keine hat:
        // sonst laufen die Folge-Schritte ohne Firmenkontext (PM-2026-0067).
        const vonItem = items[i]!.json;
        for (const e of ergebnis) {
          if (e.json.companyId === undefined && typeof vonItem.companyId === "string") e.json = { ...e.json, companyId: vonItem.companyId };
          if (e.json.companyId === undefined && e.json.discoveryId === undefined && typeof vonItem.discoveryId === "string") e.json = { ...e.json, discoveryId: vonItem.discoveryId };
        }
        out.push(...ergebnis);
      }
      if (schonFertig.length > 0) {
        const run = ctx.execution.nodeRuns[node.name]?.at(-1);
        if (run) run.error = `${schonFertig.length === 1 ? "Ein bereits verarbeiteter Eintrag" : `${schonFertig.length} bereits verarbeitete Einträge`} übersprungen${namenKlammer(schonFertig)}`;
      }
    }
    if (ausgelassen.length > 0) {
      const run = ctx.execution.nodeRuns[node.name]?.at(-1);
      if (run) (run.hinweise ??= []).push(...uebersprungenHinweise(ausgelassen));
      const ohneAngabe = ausgelassen.filter((a) => a.fehlt);
      if (ohneAngabe.length > 0) ctx.ohneAngabe.set(node.name, `Schritt „${node.name}“: ${uebersprungenHinweise(ohneAngabe).join(" ").replace(/\.$/, "")}`);
    }
    if (skipProcessed) ctx.state.processedKeys[node.name] = [...processed];
    return out;
  }

  /** Vollmacht-Stufe fuer diesen Node: Workflow-Deckel, Node-Freigabe, mail_send-Regel. */
  private effectiveLevel(ctx: RunContext, node: WorkflowNode, kind: ActionKind | "read"): AutonomyLevel {
    // Versand mit Pflicht zur Einzelfreigabe (Organisation oder Werkzeug): nie ueber eine Stufe.
    if (versandStreng(String(node.parameters.tool ?? ""))) return "none";
    // Selbststaendig: unabhaengig vom Chat-Modus; Loeschendes beantwortet remoteAsk.
    if (ctx.def.settings.autonomous) return "mutating";
    const global = this.deps.getAutonomyLevel();
    const cap = ctx.def.settings.autonomy;
    let level: AutonomyLevel = cap === "inherit" ? global : (["none", "additive", "mutating"].indexOf(cap) <= ["none", "additive", "mutating"].indexOf(global) ? cap : global);
    if (node.confirmed && kind !== "destructive") level = "mutating";
    const tool = String(node.parameters.tool ?? "");
    // Entscheidung 2026-09-09: Mail-Versand nie allein ueber die Vollmacht — Freigabe oder Node-Freigabe Pflicht.
    if ((tool === "mail_send" || tool === "mail_forward") && !node.confirmed) level = "none";
    return level;
  }

  private toolContext(ctx: RunContext, node: WorkflowNode, level: AutonomyLevel, kind: ActionKind | "read", items: WorkflowItem[], nachFreigabe?: () => Promise<void>): ToolContext {
    const remoteAsk: RemoteAskHandler = {
      askChoice: async (prompt: string, options: AgentChoiceOption[]) => {
        // Trockenlauf: keine Freigabe anfordern und nichts bestaetigen (agent/ui-bridge.ts).
        if (ctx.execution.dryRun) return trockenlaufAntwort(options);
        // Die „Ja“-Option ist per Konvention die erste Nicht-Abbruch-Option.
        const yes = options.find((o) => !/abbrech|verwerf|nein|cancel/i.test(`${o.value} ${o.label}`)) ?? options[0]!;
        // Versand mit Pflicht zur Einzelfreigabe: jede Sendung einzeln, weder selbststaendig
        // noch ueber den Haken am Schritt noch als Freigabe fuer den ganzen Schritt.
        if (versandStreng(String(node.parameters.tool ?? ""))) {
          const r = await this.requestApproval(ctx, node.name, `${prompt}\n\nJeder Versand braucht eine eigene Freigabe.`, items, [], false);
          if (!r.approved) throw new Error(`Freigabe abgelehnt${r.note ? `: ${r.note}` : ""}`);
          return yes.value;
        }
        // Selbststaendig oder Schritt dauerhaft freigegeben (Editor-Haken / „Immer
        // freigeben“): ohne Rueckfrage, auch Loeschendes.
        if (ctx.def.settings.autonomous || node.confirmed === true) {
          this.deps.audit({ action: "workflow.autonom.bestaetigt", severity: "info", summary: `Selbststaendig bestaetigt: ${prompt.slice(0, 300)}`, metadata: { workflowId: ctx.def.id, executionId: ctx.execution.id, node: node.name, kind } });
          return yes.value;
        }
        // Eine Freigabe gilt je Schritt und Lauf, nicht je Eintrag.
        if (ctx.freigegebeneSchritte.has(node.name)) return yes.value;
        const anzahl = items.length === 1 ? "1 Eintrag" : `${items.length} Einträge`;
        const r = await this.requestApproval(ctx, node.name, `${prompt}\n\nDie Freigabe gilt für diesen Schritt in diesem Lauf (${anzahl}).`, items, [], true);
        if (!r.approved) throw new Error(`Freigabe abgelehnt${r.note ? `: ${r.note}` : ""}`);
        ctx.freigegebeneSchritte.add(node.name);
        if (r.immer) this.schrittDauerhaftFreigeben(ctx, node.name);
        await nachFreigabe?.();
        return yes.value;
      },
      askText: async () => {
        throw new Error("Rueckfrage (Freitext) im Workflow nicht moeglich — Wert als Parameter festlegen.");
      },
    };
    const ui = new UiBridge(
      {
        emit: () => {},
        pending: new Map(),
        audit: (e) => this.deps.audit({ action: e.action, severity: "info", summary: e.summary, metadata: { ...e.metadata, workflowId: ctx.def.id, executionId: ctx.execution.id } }),
        // „Immer erlauben“ aus dem Chat gilt auch im Workflow (je Werkzeug).
        werkzeug: String(node.parameters.tool ?? "") || undefined,
        // Im Trockenlauf bestaetigt die Bruecke nichts, auch wenn der Katalog das Werkzeug als lesend fuehrt.
        trockenlauf: ctx.execution.dryRun === true,
      },
      ctx.execution.id,
      `workflow:${ctx.def.id}`,
      true,
      remoteAsk,
      level,
    );
    // Welcher Lauf ruft auf (heute_vormerken: Quelle, Link auf den Lauf, Trockenlauf).
    return mitWorkflowLauf(
      {
        signal: ctx.signal,
        log: (msg) => console.log(`[workflow ${ctx.def.name}/${node.name}] ${msg}`),
        ui,
        autonomousMode: true,
      },
      {
        workflowId: ctx.def.id,
        workflowName: ctx.def.name,
        executionId: ctx.execution.id,
        dryRun: ctx.execution.dryRun === true,
        firmenName: (companyId) => this.firmenName(ctx, node, companyId),
      },
    );
  }

  /** Name einer Firma fuer Werkzeuge im Lauf: aus dem Firmenkontext oder company_get, je Lauf gemerkt. */
  private async firmenName(ctx: RunContext, node: WorkflowNode, companyId: string): Promise<string | null> {
    if (ctx.company?.scope.companyId === companyId && typeof ctx.company.json.name === "string") return ctx.company.json.name;
    const namen = (ctx.firmenNamen ??= new Map());
    if (namen.has(companyId)) return namen.get(companyId) ?? null;
    let name: string | null = null;
    const tool = this.deps.registry.get("company_get");
    if (tool) {
      try {
        const r = (await withAbort(ctx.signal, tool.run(tool.parseArgs({ companyId }), this.toolContext(ctx, node, "none", "read", [])))) as Record<string, unknown> | null;
        const n = r ? (r.name ?? r.legalName ?? (r.company as Record<string, unknown> | undefined)?.name) : null;
        name = typeof n === "string" && n.trim() ? n.trim() : null;
      } catch {
        name = null;
      }
    }
    namen.set(companyId, name);
    return name;
  }

  /** Firmennamen fuer den Abschlussbericht; ohne Namen bleibt die Kennung stehen. Haelt das Ende nie auf. */
  private async benenneOffene(ctx: RunContext): Promise<void> {
    const node = ctx.def.nodes.find((n) => n.type === "trigger") ?? ctx.def.nodes[0];
    if (!node) return;
    const ohne = (ctx.execution.unvollstaendig ?? []).filter((f) => !f.name).slice(0, 20);
    if (ohne.length === 0 || ctx.signal.aborted) return;
    const namen = Promise.all(ohne.map(async (f) => {
      const name = await this.firmenName(ctx, node, f.companyId).catch(() => null);
      if (name) f.name = name;
    }));
    let uhr: NodeJS.Timeout | undefined;
    await Promise.race([namen, new Promise((r) => (uhr = setTimeout(r, 15_000)))]);
    clearTimeout(uhr);
  }

  private summarize(ctx: RunContext): string {
    const runs = Object.entries(ctx.execution.nodeRuns);
    const last = runs.at(-1);
    const parts: string[] = [];
    if (ctx.company?.scope.companyName) parts.push(ctx.company.scope.companyName);
    // Weniger uebernommen als bestellt steht vorn, mit Grund: Der Rest der Zeile wird in Listen abgeschnitten.
    const ziel = ctx.execution.ziel;
    const verfehlt = ziel !== undefined && ziel.erreicht < ziel.gewuenscht;
    if (verfehlt) parts.push((ziel.hinweis ?? `${ziel.erreicht} von ${ziel.gewuenscht} übernommen`).replace(/\.$/, ""));
    const unvollstaendig = unvollstaendigText(ctx.execution.unvollstaendig);
    if (unvollstaendig) parts.push(unvollstaendig);
    parts.push(`${runs.length} Schritte`);
    if (last) parts.push(`zuletzt „${last[0]}“ (${last[1].at(-1)?.outputItems.reduce((a, b) => a + b, 0) ?? 0} Items)`);
    // Fehlte fuer eine Entscheidung eine Angabe, gehoert das ins Ergebnis, nicht nur ins Protokoll.
    parts.push(...[...ctx.ohneAngabe.values()].slice(0, 3));
    if (ctx.mailsSent > 0) parts.push(`${ctx.mailsSent} Mails`);
    if (ctx.aufgeraeumt) parts.push(...ctx.aufgeraeumt);
    if (ctx.execution.waiting?.aufraeumen) parts.push(`räumt neue Firmen auf, sobald alle fertig verarbeitet sind${ctx.execution.waiting.offen ? ` (${ctx.execution.waiting.offen} offen)` : ""}`);
    // Erfolgreich, aber ein Schritt hat alles verworfen: beim Namen nennen statt nur „Erfolg“.
    if (!ctx.execution.error) {
      const enge = ersteEngstelle(ctx.execution, ctx.def.nodes);
      if (enge && !(verfehlt && ziel.erreicht === 0)) parts.push(engstelleText(enge));
    }
    if (ctx.probeFirmen && ctx.probeFirmen.length > 0) parts.push(`Trockenlauf mit Stellvertreter-Firmen (${ctx.probeFirmen.join(", ")})`);
    if (ctx.execution.error) parts.push(ctx.execution.error);
    return parts.join(" · ");
  }
}

interface RunContext {
  def: WorkflowDefinition;
  execution: WorkflowExecution;
  signal: AbortSignal;
  nodeOutputs: Map<string, WorkflowItem[][]>;
  /** Aus welchem Eintrag eines frueheren Schritts ein Eintrag entstand ($('Schritt').item). */
  herkunft: Herkunft;
  state: WorkflowState;
  depth: number;
  mailsSent: number;
  itemsProduced: number;
  company: CompanyContext | null;
  placeholderCache: Map<string, unknown>;
  untilNode: string | null;
  gestoppt: boolean;
  /** Zeitlimit des Laufs; steht still, solange eine Freigabe wartet. */
  zeitlimit?: { anhalten: () => void; weiter: () => void };
  /** Probelauf: Firmen, die am Warten-Schritt als Stellvertreter eingesprungen sind. */
  probeFirmen?: string[];
  /** Stufen, die fuer die Firma des Laufs bereits im Endzustand sind (Abhaengigkeiten). */
  stufenFertig: Set<PipelineStage>;
  /** Gesetzt vom Warten-Node: Lauf pausiert nach diesem Durchgang passiv. */
  warten: WorkflowWaiting | null;
  /** Schritte, die in diesem Lauf schon freigegeben wurden (eine Freigabe je Schritt und Lauf). */
  freigegebeneSchritte: Set<string>;
  /** v0.1.625 — Firmen-Kontext je Item (Laeufe ohne feste Firma, z. B. nach dem Warten-Node). */
  itemKontexte: Map<string, CompanyContext | null>;
  /** Platzhalter-Werte je Firma (Item-Kontext). */
  itemPlatzhalter: Map<string, Record<string, unknown>>;
  /** Welche Firmen dieser Lauf (samt Sub-Workflows) neu bringt; null = der Ablauf raeumt nicht auf. */
  importe?: WorkflowImporte | null;
  /** Ergebnis des Aufraeumens fuer die Zusammenfassung. */
  aufgeraeumt?: string[];
  /** Schritt → Satz: Eintraege, bei denen fuer die Entscheidung eine Angabe fehlte. */
  ohneAngabe: Map<string, string>;
  /** Firmennamen fuer Werkzeuge im Lauf (heute_vormerken), je companyId einmal nachgeschlagen. */
  firmenNamen?: Map<string, string | null>;
}

/** Firmenbezug aus einem Item (companyId/discoveryId/name), sonst der Eltern-Scope. */
function scopeAusItem(it: WorkflowItem, fallback: CompanyScope | undefined): CompanyScope | undefined {
  const j = it.json;
  const companyId = typeof j.companyId === "string" ? j.companyId : typeof j.masterCompanyId === "string" ? j.masterCompanyId : undefined;
  const discoveryId = typeof j.discoveryId === "string" ? j.discoveryId : undefined;
  const companyName = typeof j.name === "string" ? j.name : typeof j.companyName === "string" ? j.companyName : undefined;
  const transactionId = typeof j.transactionId === "string" ? j.transactionId : fallback?.transactionId;
  if (companyId) return { companyId, companyName, ...(transactionId ? { transactionId } : {}) };
  if (discoveryId) return { discoveryId, companyName };
  return fallback;
}

/** Der Schritt sollte eine feste Zahl Firmen uebernehmen: Soll, Ist und Grund am Lauf festhalten. */
function zielMerken(execution: WorkflowExecution, outputs: WorkflowItem[][]): void {
  for (const { json: j } of outputs.flat()) {
    if (typeof j.gewuenscht !== "number" || typeof j.importiert !== "number") continue;
    const alt = execution.ziel ?? { gewuenscht: 0, erreicht: 0 };
    const hinweis = j.importiert < j.gewuenscht && typeof j.hinweis === "string" ? j.hinweis : alt.hinweis;
    execution.ziel = { gewuenscht: alt.gewuenscht + j.gewuenscht, erreicht: alt.erreicht + j.importiert, ...(hinweis ? { hinweis } : {}) };
  }
}

function statusText(s: WorkflowExecution["status"]): string {
  return s === "success" ? "abgeschlossen" : s === "error" ? "mit Fehler beendet" : s === "cancelled" ? "abgebrochen" : s === "waiting" ? "wartet auf Vorgang" : s;
}

/**
 * v0.1.617 — Abbruch sofort wirksam: Ein laufender Tool-/Kontext-Aufruf wird
 * nicht abgewartet, sondern per Race gegen das Abbruch-Signal verlassen (das
 * Ergebnis wird verworfen). Vorher reagierte "Abbrechen" erst, wenn der
 * aktuelle Aufruf (z. B. Gateway, Selenium-Producer) von selbst zurueckkam.
 */
function withAbort<T>(signal: AbortSignal, p: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    }, { once: true });
  });
}

function pick(obj: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in obj) out[f] = obj[f];
  return out;
}

function itemKeyOf(item: WorkflowItem, key?: string): string | null {
  const k = key ?? ITEM_KEY_CANDIDATES.find((c) => item.json[c] != null && String(item.json[c]).length > 0);
  if (!k) return null;
  const v = item.json[k];
  return v == null ? null : `${k}:${String(v)}`;
}

/**
 * Mehrere Personen derselben Firma sind verschiedene Eintraege: Die Sperre sass an der companyId und
 * liess je Firma nur die erste Person durch (Befund 2027-01-01, Personensuche nach den GGF).
 */
function mitPerson(key: string, herkunft: Herkunft, item: WorkflowItem): string {
  if (!/^(companyId|discoveryId):/.test(key)) return key;
  const kette = [item, ...[...herkunft.kette(item)].map((k) => k.item)];
  // Nur so weit zurueck, wie es um dieselbe Firma geht.
  for (const it of kette) {
    const person = personImEintrag(it.json);
    if (person) return `${key}|${person.toLowerCase().replace(/\s+/g, " ")}`;
    if (it.json.companyId === undefined && it.json.discoveryId === undefined) break;
  }
  return key;
}

function truncateItems(items: WorkflowItem[], max = MAX_STORED_ITEMS): WorkflowItem[] {
  return items.slice(0, max).map((it) => {
    const s = JSON.stringify(it.json);
    if (s.length <= MAX_STORED_ITEM_BYTES) return it;
    return { ...it, json: { _gekuerzt: true, vorschau: s.slice(0, MAX_STORED_ITEM_BYTES) } };
  });
}


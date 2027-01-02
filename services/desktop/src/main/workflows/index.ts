import { argumenteAbbilden, rolleAufloesen, type AufgeloesteRolle } from "./rollen";
// W1 — WorkflowService: Fassade fuer Store, Engine, Zeitplan-Trigger,
// Ereignis-Trigger (W4-Haken), Freigaben und Katalog. Eine Instanz je App.

import { randomUUID } from "node:crypto";
import { paths } from "../../core/platform";
import { fetchAllTransactionEntities } from "../transaction-entities";
import type { ToolRegistry } from "../agent/tool-registry";
import type { LlmProviderManager } from "../agent/providers";
import { istDienstGemeint } from "../../shared/dienst-vorlagen";
import type { AutonomyLevel } from "../../shared/types";
import {
  DEFAULT_WORKFLOW_SETTINGS,
  WORKFLOW_LIMITS,
  type OrgWorkflowRow,
  type WorkflowApproval,
  type WorkflowCatalogEntry,
  type WorkflowErgebnisFelder,
  type WorkflowDefinition,
  type WorkflowEventKind,
  type WorkflowExecution,
  type WorkflowImportVorschau,
  type WorkflowItem,
  type WorkflowListEntry,
  type WorkflowProgressFrame,
} from "../../shared/workflow-types";
import { WorkflowStore, validateDefinition, type ValidationProblem } from "./store";
import { feldHinweise } from "./feld-hinweise";
import { feldPruefung } from "./feld-pruefung";
import { ergebnisFelder } from "./ergebnisfelder";
import { wachVermerken } from "../transaction-pipeline";
import { WorkflowRunner } from "./runner";
import { ablaufLage } from "./lage";
import { HEUTE_ABLAEUFE_LEER, HEUTE_ABLAUF_MINUTEN, type HeuteAblaeufe } from "../../shared/heute-types";
import { buildCatalog, catalogForAgent, isToolAllowedInWorkflows } from "./catalog";
import type { CompanyScope } from "./context";
import { WORKFLOW_TEMPLATES, templateToDefinition } from "./templates";
import { portalStand } from "../kontaktstrecke/portal-stand";
import { PRUEFRUNDE_MS, istLeadPruefung, naechsterZeitplanStart, zeitplanFaellig, type ZeitplanLage } from "./zeitplan";
import { importEntwuerfe, importVorschau, workflowDateiErstellen, workflowDateiLesen, workflowDateiname } from "./datei";

const TICK_MS = 60_000;

export interface WorkflowServiceDeps {
  registry: ToolRegistry;
  providers: LlmProviderManager;
  getAutonomyLevel: () => AutonomyLevel;
  getTier: () => string | null;
  isSignedIn: () => boolean;
  emit: (frame: WorkflowProgressFrame) => void;
  audit: (entry: { action: string; severity: "info" | "warning" | "error"; summary: string; metadata: Record<string, unknown> }) => void;
  notify: (m: { art: "fertig" | "freigabe" | "fehler"; title: string; body: string; workflowId: string; executionId: string; approvalId?: string; dedupKey?: string }) => void;
  /** Feature-Vorgabe der Organisation. */
  featureEnabled: () => boolean;
  /** Verbundene Dienste, damit ein Filter den Dienst beim Namen nennen kann. */
  dienste?: () => Array<{ id: string; name: string; slug: string }>;
  /** Gateway-Lesezugriff fuer dynamische Firmenquellen (Matrix, Vorgaenge). */
  gatewayRequest: <T>(path: string, opts?: { method?: string; body?: unknown }) => Promise<T>;
  /** Heute-Eintraege so sichern, dass sie ohne ihre Firma auskommen (vor dem Ruhen oder Entfernen). */
  heuteFesthalten?: (companyIds: string[]) => Promise<Map<string, { eintraege: number; gesichert: boolean }>>;
  /** Lokale Ablagen einer entfernten Firma loeschen (Screenshots der Recherche). */
  firmaEntfernt?: (companyId: string) => Promise<unknown>;
  /** Eigene actorId (fuer „von mir geteilt“). */
  getActorId: () => string | null;
}

export class WorkflowService {
  readonly store: WorkflowStore;
  readonly runner: WorkflowRunner;
  private timer: NodeJS.Timeout | null = null;
  /** Workflows, deren Zeitplan-Runde gerade laeuft (der Takt darf keine zweite starten). */
  private readonly zeitplanRunden = new Set<string>();
  /** Lead-Pruefung der Strecken: wann zuletzt nachgesehen wurde, je Workflow. */
  private readonly pruefRunden = new Map<string, number>();
  /** Wartende Laeufe (Status „wartet“) fuer die Heute-Liste; null = noch nicht eingelesen. */
  private wartende: Map<string, string> | null = null;

  constructor(private readonly deps: WorkflowServiceDeps, dir?: string) {
    this.store = new WorkflowStore(dir);
    this.runner = new WorkflowRunner({
      registry: deps.registry,
      store: this.store,
      providers: deps.providers,
      getAutonomyLevel: deps.getAutonomyLevel,
      emit: (frame) => {
        // Wartende Laeufe mitschreiben: ihre Dateien sind oft Tage alt und fielen
        // sonst aus der Lage der Heute-Liste.
        if (frame.kind === "execution-finished" && this.wartende) {
          if (frame.execution.status === "waiting") this.wartende.set(frame.execution.id, frame.execution.workflowId);
          else this.wartende.delete(frame.execution.id);
        }
        deps.emit(frame);
      },
      audit: deps.audit,
      getDefinition: (id) => this.store.get(id),
      notify: deps.notify,
      gatewayRequest: (path) => deps.gatewayRequest(path),
      aufraeumen: {
        ausfuehren: async (companyId, aktion, grund) => {
          const id = encodeURIComponent(companyId);
          if (aktion === "aussetzen") await deps.gatewayRequest(`/v1/companies/${id}/hold`, { method: "PUT", body: { reason: grund.slice(0, 300) } });
          else if (aktion === "ruhen") await deps.gatewayRequest(`/v1/firmen/${id}/zustand`, { method: "PUT", body: { zustand: "ruhend", ab: "sofort", quelle: "workflow" } });
          else {
            await deps.gatewayRequest(`/v1/companies/${id}`, { method: "DELETE" });
            await deps.firmaEntfernt?.(companyId).catch(() => undefined);
          }
        },
        ...(deps.heuteFesthalten ? { festhalten: deps.heuteFesthalten } : {}),
      },
    });
  }

  start(): void {
    if (this.timer) return;
    // Beim Start: offene Freigaben aus einem frueheren Prozess verfallen
    // (ihr Lauf lebt nicht mehr).
    const open = this.store.listApprovals();
    let changed = false;
    for (const a of open) {
      if (a.status === "open") {
        a.status = "expired";
        a.decidedAt = new Date().toISOString();
        a.note = "App wurde beendet, bevor entschieden wurde";
        changed = true;
      }
    }
    if (changed) this.store.saveApprovals(open);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    setTimeout(() => void this.tick(), 30_000);
    // v0.1.607 — Laeufe, die beim Beenden/Update noch liefen, fortsetzen
    // (Warten-Node) oder als abgebrochen markieren.
    setTimeout(() => void this.resumeInterrupted(), 20_000);
  }

  async resumeInterrupted(): Promise<{ fortgesetzt: number; abgebrochen: number }> {
    let fortgesetzt = 0;
    let abgebrochen = 0;
    if (!this.deps.isSignedIn()) return { fortgesetzt, abgebrochen };
    const laufend = new Set(this.runner.runningExecutions().map((e) => e.id));
    for (const w of this.store.list()) {
      for (const ex of this.store.listExecutions(w.id, 20)) {
        if (ex.status !== "running" || laufend.has(ex.id)) continue;
        const def = this.store.get(w.id);
        if (!def) continue;
        const r = await this.runner.resume(def, ex).catch(() => null);
        if (r && r.status !== "cancelled") fortgesetzt++;
        else abgebrochen++;
      }
    }
    if (fortgesetzt + abgebrochen > 0) {
      this.deps.audit({ action: "workflow.resume", severity: "info", summary: `Unterbrochene Workflow-Laeufe: ${fortgesetzt} fortgesetzt, ${abgebrochen} abgebrochen`, metadata: { fortgesetzt, abgebrochen } });
    }
    return { fortgesetzt, abgebrochen };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const ex of this.runner.runningExecutions()) this.runner.cancel(ex.id);
  }

  // ---- Katalog ---------------------------------------------------------------

  catalog(): WorkflowCatalogEntry[] {
    return buildCatalog(this.deps.registry);
  }

  catalogText(): string {
    return catalogForAgent(this.catalog());
  }

  toolExists(name: string): boolean {
    return isToolAllowedInWorkflows(name) && this.deps.registry.get(name) !== undefined;
  }

  // ---- Definitionen ----------------------------------------------------------

  list(): WorkflowListEntry[] {
    const approvals = this.store.listApprovals().filter((a) => a.status === "open");
    return this.store.list().map((w) => {
      const last = this.store.listExecutions(w.id, 1)[0];
      return {
        id: w.id,
        name: w.name,
        description: w.description,
        version: w.version,
        enabled: w.enabled,
        trigger: w.trigger,
        nodeCount: w.nodes.filter((n) => n.type !== "note").length,
        lastRun: last ? { id: last.id, status: last.status, startedAt: last.startedAt, summary: last.summary, ...(last.ziel ? { ziel: last.ziel } : {}), ...(last.unvollstaendig ? { unvollstaendig: last.unvollstaendig } : {}) } : null,
        nextRunAt: this.nextRunAt(w, () => (last ? Date.parse(last.startedAt) : 0)),
        openApprovals: approvals.filter((a) => a.workflowId === w.id).length,
        autonomous: w.settings.autonomous === true,
        blocked: this.blockedReason(w),
      };
    });
  }

  get(id: string): WorkflowDefinition | null {
    return this.store.get(id);
  }

  resolve(idOrName: string): WorkflowDefinition | null {
    return this.store.get(idOrName) ?? this.store.findByName(idOrName);
  }

  validate(def: WorkflowDefinition): ValidationProblem[] {
    return validateDefinition(def, (n) => this.toolExists(n), (id) => this.store.get(id));
  }

  /** Grund, warum der Workflow gerade nicht laufen kann (Policy, Modell). */
  blockedReason(def: WorkflowDefinition): string | null {
    if (!this.deps.featureEnabled()) return "Workflows sind in deiner Organisation abgeschaltet.";
    for (const n of def.nodes) {
      if (n.type === "tool" && !n.disabled) {
        const t = String(n.parameters.tool ?? "");
        if (!this.toolExists(t)) return `Schritt „${n.name}“: Tool ${t} ist nicht verfuegbar (abgeschaltet oder unbekannt).`;
      }
      if (n.type === "ai" && !n.disabled && !this.deps.providers.getStatus().ready) {
        return `Schritt „${n.name}“: kein Hintergrund-Modell bereit (API-Schluessel, ChatGPT-Abo oder lokales Modell noetig).`;
      }
    }
    return null;
  }

  /** Hinweise zu leicht missverstandenen Feldern; blockieren den Lauf nicht (siehe feld-hinweise.ts). */
  hinweise(def: WorkflowDefinition): ValidationProblem[] {
    return [...feldPruefung(def, (w, outputPath) => this.ergebnisFelder(w, outputPath)), ...feldHinweise(def)];
  }

  /** Felder, die ein Folgeschritt nach diesem Werkzeug vorfindet; null = nicht bekannt. */
  private ergebnisFelder(werkzeug: string, outputPath?: string): WorkflowErgebnisFelder | null {
    return ergebnisFelder(werkzeug, { ...(outputPath ? { outputPath } : {}), schema: this.deps.registry.get(werkzeug)?.ergebnisSchema });
  }

  /** Wirft, wenn der Plan keine weiteren Workflows mehr zulaesst. */
  private pruefePlan(neue: number): void {
    // Unbekannter Plan (noch nicht geladen, offline) begrenzt nicht. Frueher galt er hier als
    // "free": Enterprise-Konten bekamen kurz nach dem Start "Dein Plan (free) erlaubt 1 Workflow"
    // (Befund Joyce 2026-12-03). Der Plan-Cache sagt selbst: null heisst nie kuenstliche Verknappung.
    const tier = this.deps.getTier()?.toLowerCase() ?? null;
    const limit = tier ? (WORKFLOW_LIMITS[tier]?.maxWorkflows ?? null) : null;
    if (limit !== null && this.store.list().length + neue > limit) {
      throw new Error(`Dein Plan (${tier}) erlaubt ${limit} Workflow${limit === 1 ? "" : "s"}. Mehr im Starter-Plan (Einstellungen → Abo).`);
    }
  }

  save(input: Parameters<WorkflowStore["save"]>[0], opts: { createdBy: "user" | "agent" }): { workflow: WorkflowDefinition; problems: ValidationProblem[]; hinweise: ValidationProblem[] } {
    const isNew = !input.id || !this.store.get(input.id);
    if (isNew) this.pruefePlan(1);
    const workflow = this.store.save(input, opts);
    const problems = this.validate(workflow);
    this.deps.audit({
      action: isNew ? "workflow.create" : "workflow.update",
      severity: "info",
      summary: `Workflow „${workflow.name}“ ${isNew ? "angelegt" : `aktualisiert (v${workflow.version})`}`,
      metadata: { workflowId: workflow.id, nodes: workflow.nodes.length, trigger: workflow.trigger.kind, createdBy: opts.createdBy, problems: problems.length },
    });
    return { workflow, problems, hinweise: this.hinweise(workflow) };
  }

  patch(id: string, patch: Partial<WorkflowDefinition>): WorkflowDefinition | null {
    const w = this.store.patch(id, patch);
    if (w) this.deps.audit({ action: "workflow.update", severity: "info", summary: `Workflow „${w.name}“ geaendert (v${w.version})`, metadata: { workflowId: id, felder: Object.keys(patch) } });
    return w;
  }

  delete(id: string): boolean {
    const w = this.store.get(id);
    if (!w) return false;
    for (const ex of this.runner.runningExecutions()) if (ex.workflowId === id) this.runner.cancel(ex.id);
    this.store.delete(id);
    this.store.deleteExecutions(id);
    this.store.deleteState(id);
    this.deps.audit({ action: "workflow.delete", severity: "warning", summary: `Workflow „${w.name}“ geloescht`, metadata: { workflowId: id } });
    return true;
  }

  // ---- Laeufe -----------------------------------------------------------------

  async run(
    id: string,
    opts: { trigger: WorkflowExecution["trigger"]; dryRun?: boolean; inputItems?: WorkflowItem[]; company?: CompanyScope; companyQuery?: string; untilNode?: string; nachgeholt?: string },
  ): Promise<WorkflowExecution> {
    const def = this.store.get(id);
    if (!def) throw new Error("Workflow nicht gefunden.");
    const blocked = this.blockedReason(def);
    if (blocked) throw new Error(blocked);
    const problems = this.validate(def);
    if (problems.length > 0) throw new Error(`Workflow unvollstaendig: ${problems.map((p) => (p.node ? `${p.node}: ` : "") + p.message).join("; ")}`);
    let company = opts.company;
    if (!company?.companyId && !company?.discoveryId && opts.companyQuery) {
      const kandidaten = await this.resolveCompany(opts.companyQuery);
      if (kandidaten.length === 0) throw new Error(`Keine Firma zu „${opts.companyQuery}“ gefunden.`);
      if (kandidaten.length > 1 && !kandidaten.some((k) => k.name.toLowerCase() === opts.companyQuery!.trim().toLowerCase())) {
        throw new Error(`Mehrere Firmen passen zu „${opts.companyQuery}“: ${kandidaten.slice(0, 5).map((k) => `${k.name} (${k.companyId})`).join(", ")} — bitte companyId angeben.`);
      }
      const k = kandidaten.find((x) => x.name.toLowerCase() === opts.companyQuery!.trim().toLowerCase()) ?? kandidaten[0]!;
      company = { companyId: k.companyId, companyName: k.name };
    }
    return this.runner.run(def, { trigger: opts.trigger, dryRun: opts.dryRun, inputItems: opts.inputItems, company, untilNode: opts.untilNode, nachgeholt: opts.nachgeholt });
  }

  // ---- W8 — Vorlagen -------------------------------------------------------------

  templates(): Array<{ id: string; name: string; description: string; scope: "company" | "none"; trigger: string; verfuegbar: boolean; fehlendeTools: string[]; fehlendeDienste: string[]; requires?: string }> {
    const alle = this.deps.registry.list();
    return WORKFLOW_TEMPLATES.map((t) => {
      const fehlende = t.tools.filter((n) => !this.toolExists(n));
      const fehlendeDienste = [...new Set(Object.entries(t.rollen ?? {}).filter(([name, r]) => { const a = rolleAufloesen(name, r, alle); return !a.tool && a.kandidaten.length === 0; }).map(([, r]) => r.dienstName))];
      return { id: t.id, name: t.name, description: t.description, scope: t.scope, trigger: t.trigger.kind, verfuegbar: fehlende.length === 0 && fehlendeDienste.length === 0, fehlendeTools: fehlende, fehlendeDienste, requires: t.requires };
    });
  }

  /** Rollen einer Vorlage aufloesen; ungeloeste mit den Werkzeugen des Dienstes als Auswahl. */
  templateRollen(templateId: string, vorgaben: Record<string, string> = {}): AufgeloesteRolle[] {
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === templateId);
    if (!t?.rollen) return [];
    const alle = this.deps.registry.list();
    const angaben = (rolle: string) => t.nodes.find((n) => n.parameters?.tool === `@rolle:${rolle}`)?.parameters?.args as Record<string, unknown> | undefined;
    return Object.entries(t.rollen).map(([name, r]) => rolleAufloesen(name, r, alle, vorgaben[name], angaben(name)));
  }

  /** Vorlage anlegen; benoetigte Sub-Vorlage wird mit angelegt (oder wiederverwendet). */
  createFromTemplate(templateId: string, werkzeuge: Record<string, string> = {}): { workflow: WorkflowDefinition; problems: ValidationProblem[]; angelegt: string[]; hinweise: string[] } {
    const t0 = WORKFLOW_TEMPLATES.find((x) => x.id === templateId);
    if (!t0) throw new Error("Vorlage nicht gefunden.");
    const fehlende = t0.tools.filter((n) => !this.toolExists(n));
    if (fehlende.length > 0) throw new Error(`Vorlage braucht Werkzeuge, die nicht verfügbar sind: ${fehlende.join(", ")}`);
    // C5: Rollen gegen die verbundenen Dienste aufloesen, Argumente abbilden.
    const hinweise: string[] = [];
    let t = t0;
    if (t0.rollen) {
      const aufgeloest = this.templateRollen(templateId, werkzeuge);
      const offen = aufgeloest.filter((r) => !r.tool);
      if (offen.length > 0) {
        const text = offen
          .map((r) => {
            const def = t0.rollen![r.rolle]!;
            return r.kandidaten.length === 0
              ? `${def.dienstName} ist nicht verbunden (Einstellungen → Verbindungen → Weitere Dienste)`
              : `${def.dienstName}: kein Werkzeug für „${def.zweck}“ erkannt — bitte eines wählen (werkzeuge.${r.rolle}): ${r.kandidaten.slice(0, 15).map((k) => k.name).join(", ")}`;
          })
          .join("; ");
        throw new Error(`Vorlage braucht Werkzeuge verbundener Dienste: ${text}`);
      }
      const jeRolle = new Map(aufgeloest.map((r) => [r.rolle, r.tool!]));
      t = {
        ...t0,
        nodes: t0.nodes.map((n) => {
          const tool = typeof n.parameters?.tool === "string" ? (n.parameters.tool as string) : "";
          if (!tool.startsWith("@rolle:")) return n;
          const echt = jeRolle.get(tool.slice("@rolle:".length));
          const werkzeug = echt ? this.deps.registry.get(echt) : undefined;
          if (!echt || !werkzeug) return n;
          const abgebildet = argumenteAbbilden((n.parameters.args ?? {}) as Record<string, unknown>, werkzeug);
          if (abgebildet.offenePflichtfelder.length > 0) hinweise.push(`Schritt „${n.name}“ (${echt}): Pflichtfelder ohne Wert — ${abgebildet.offenePflichtfelder.join(", ")}; bitte im Editor ergänzen.`);
          return { ...n, parameters: { ...n.parameters, tool: echt, args: abgebildet.args } };
        }),
      };
    }
    const angelegt: string[] = [];
    let subId: string | undefined;
    if (t.requires) {
      const subT = WORKFLOW_TEMPLATES.find((x) => x.id === t.requires);
      if (subT) {
        const vorhanden = this.store.list().find((w) => w.name === subT.name);
        if (vorhanden) subId = vorhanden.id;
        else {
          const r = this.save(templateToDefinition(subT), { createdBy: "user" });
          subId = r.workflow.id;
          angelegt.push(r.workflow.name);
        }
      }
    }
    const r = this.save(templateToDefinition(t, subId), { createdBy: "user" });
    angelegt.push(r.workflow.name);
    return { ...r, angelegt, hinweise };
  }

  // ---- W7 — Teilen mit der Organisation ----------------------------------------

  /** Kopie der Definition in den Tenant legen (erneut = aktualisieren). */
  async shareToOrg(id: string): Promise<OrgWorkflowRow> {
    const def = this.store.get(id);
    if (!def) throw new Error("Workflow nicht gefunden.");
    // Ohne lokale Bezuege: Pin-Daten, feste Firmenlisten, Sub-Workflow-IDs bleiben, Trigger wird manuell.
    const { pinData: _pin, sharedFrom: _sf, ...rest } = def;
    void _pin;
    void _sf;
    const definition: Record<string, unknown> = {
      ...rest,
      trigger: def.trigger.kind === "schedule" ? { ...def.trigger, companyIds: [] } : def.trigger,
      enabled: true,
    };
    const r = await this.deps.gatewayRequest<{ workflow: OrgWorkflowRow }>("/v1/tenants/me/workflows", {
      method: "POST",
      body: { sourceId: def.id, name: def.name, description: def.description, version: def.version, definition },
    });
    this.deps.audit({ action: "workflow.share", severity: "info", summary: `Workflow „${def.name}“ mit der Organisation geteilt`, metadata: { workflowId: def.id, orgWorkflowId: r.workflow.id } });
    return r.workflow;
  }

  async listOrgWorkflows(): Promise<OrgWorkflowRow[]> {
    const r = await this.deps.gatewayRequest<{ items: OrgWorkflowRow[] }>("/v1/tenants/me/workflows");
    return r.items ?? [];
  }

  async revokeOrgWorkflow(orgId: string): Promise<void> {
    await this.deps.gatewayRequest(`/v1/tenants/me/workflows/${encodeURIComponent(orgId)}`, { method: "DELETE" });
    this.deps.audit({ action: "workflow.share.revoke", severity: "info", summary: `Geteilter Workflow ${orgId} zurueckgezogen`, metadata: { orgWorkflowId: orgId } });
  }

  /** Geteilten Workflow als eigene Kopie uebernehmen (Trigger manuell, Freigaben zurueckgesetzt). */
  async adoptFromOrg(orgId: string): Promise<{ workflow: WorkflowDefinition; problems: ValidationProblem[] }> {
    const r = await this.deps.gatewayRequest<{ workflow: OrgWorkflowRow }>(`/v1/tenants/me/workflows/${encodeURIComponent(orgId)}`);
    const src = r.workflow;
    const d = (src.definition ?? {}) as Partial<WorkflowDefinition>;
    if (!Array.isArray(d.nodes) || !d.connections || !d.trigger) throw new Error("Geteilte Definition ist unvollstaendig.");
    const vorhanden = this.store.list().find((w) => w.sharedFrom?.orgWorkflowId === src.id);
    const nodes = d.nodes.map((n) => ({ ...n, confirmed: false }));
    const saved = this.save(
      {
        ...(vorhanden ? { id: vorhanden.id } : {}),
        name: vorhanden?.name ?? src.name,
        description: src.description,
        nodes,
        connections: d.connections,
        variables: d.variables ?? {},
        trigger: { kind: "manual" },
        settings: { ...DEFAULT_WORKFLOW_SETTINGS, ...(d.settings ?? {}), errorWorkflowId: undefined, autonomous: false },
        origin: { kind: "org" },
        enabled: true,
        sharedFrom: { orgWorkflowId: src.id, sharedBy: src.sharedByName ?? src.sharedBy },
      },
      { createdBy: "user" },
    );
    this.deps.audit({ action: "workflow.adopt", severity: "info", summary: `Geteilter Workflow „${src.name}“ uebernommen`, metadata: { orgWorkflowId: src.id, workflowId: saved.workflow.id } });
    return saved;
  }

  // ---- Weitergeben als Datei (datei.ts) -------------------------------------------

  /** Workflow samt Unter-Workflows als Datei, ohne Zugaenge, Laeufe, Freigaben und Firmenlisten. */
  exportieren(id: string): { name: string; dateiname: string; text: string; hinweise: string[] } {
    const def = this.store.get(id);
    if (!def) throw new Error("Workflow nicht gefunden.");
    const { datei, hinweise } = workflowDateiErstellen(def, { hole: (x) => this.store.get(x), avaVersion: paths().version(), ...(this.deps.dienste ? { dienste: this.deps.dienste() } : {}) });
    this.deps.audit({ action: "workflow.export", severity: "info", summary: `Workflow „${def.name}“ als Datei exportiert`, metadata: { workflowId: def.id, workflows: datei.workflows.length } });
    return { name: def.name, dateiname: workflowDateiname(def.name), text: `${JSON.stringify(datei, null, 2)}\n`, hinweise };
  }

  /** Datei pruefen, ohne etwas anzulegen. */
  importPruefen(text: string): WorkflowImportVorschau {
    return importVorschau(workflowDateiLesen(text), { toolExists: (n) => this.toolExists(n) });
  }

  /** Datei uebernehmen: alles oder nichts, ohne Freigaben, Zeitplaene und Ereignisse pausiert. */
  importieren(text: string, opts: { createdBy: "user" | "agent" }): { workflow: WorkflowDefinition; problems: ValidationProblem[]; angelegt: string[]; vorschau: WorkflowImportVorschau } {
    const datei = workflowDateiLesen(text);
    const vorschau = importVorschau(datei, { toolExists: (n) => this.toolExists(n) });
    const entwuerfe = importEntwuerfe(datei, { neueId: () => `wf_${randomUUID().slice(0, 12)}`, nameVergeben: (n) => this.store.findByName(n) !== null });
    this.pruefePlan(entwuerfe.length);
    const fertig: Array<ReturnType<WorkflowService["save"]>> = [];
    try {
      for (const e of entwuerfe) fertig.push(this.save(e, opts));
    } catch (err) {
      for (const f of fertig) this.store.delete(f.workflow.id);
      throw err;
    }
    const haupt = fertig.at(-1)!;
    this.deps.audit({ action: "workflow.import", severity: "info", summary: `Workflow „${haupt.workflow.name}“ aus einer Datei importiert`, metadata: { workflowId: haupt.workflow.id, workflows: fertig.length, avaVersion: datei.avaVersion } });
    return { workflow: haupt.workflow, problems: haupt.problems, angelegt: fertig.map((f) => f.workflow.name), vorschau };
  }

  isSharedByMe(row: OrgWorkflowRow): boolean {
    return row.sharedBy === this.deps.getActorId();
  }

  /** W6 — grobe Kostenuebersicht je Lauf (Anzahl Schritte je Kostenklasse). */
  estimate(def: WorkflowDefinition): { frei: number; kontingent: number; ki: number; extern: number; platzhalter: number; hinweis: string } {
    const cat = new Map(this.catalog().map((c) => [c.type, c]));
    const out = { frei: 0, kontingent: 0, ki: 0, extern: 0, platzhalter: 0, hinweis: "" };
    for (const n of def.nodes) {
      if (n.disabled || n.type === "note" || n.type === "trigger") continue;
      const entry = n.type === "tool" ? cat.get(`tool:${String(n.parameters.tool)}`) : cat.get(n.type);
      const cls = entry?.costClass ?? "frei";
      out[cls]++;
      if (JSON.stringify(n.parameters).match(/\$[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß]*(?!\s*\()/)) out.platzhalter++;
    }
    const teile: string[] = [];
    if (out.ki > 0) teile.push(`${out.ki} KI-Schritt${out.ki > 1 ? "e" : ""}`);
    if (out.platzhalter > 0) teile.push(`${out.platzhalter} Schritt${out.platzhalter > 1 ? "e" : ""} mit Platzhaltern (je ein Modell-Aufruf)`);
    if (out.kontingent > 0) teile.push(`${out.kontingent} Kontingent-Schritt${out.kontingent > 1 ? "e" : ""} (Scan/Import/Profil)`);
    if (out.extern > 0) teile.push(`${out.extern} externe${out.extern > 1 ? "" : "r"} Aufruf${out.extern > 1 ? "e" : ""} (CRM/Mail/Apify)`);
    out.hinweis = teile.length > 0 ? `Je Firma: ${teile.join(", ")}. Firmen-Kontext kostet keinen KI-Aufruf.` : "Je Firma: nur lokale/freie Schritte.";
    return out;
  }

  /**
   * Mehrere Firmen „in die Pipeline“: je Firma ein Lauf (Leitgedanke bleibt),
   * bis zu 3 parallel, Ergebnis als Stapel-Zusammenfassung.
   */
  async runBatch(
    id: string,
    firmen: Array<CompanyScope | { companyQuery: string }>,
    opts: { trigger: WorkflowExecution["trigger"]; dryRun?: boolean },
  ): Promise<{ gestartet: number; fertig: Array<{ firma: CompanyScope | null; status: string; summary?: string; error?: string; executionId?: string }> }> {
    const def = this.store.get(id);
    if (!def) throw new Error("Workflow nicht gefunden.");
    const scopes: CompanyScope[] = [];
    const fehler: Array<{ firma: CompanyScope | null; status: string; error: string }> = [];
    for (const f of firmen.slice(0, 200)) {
      if ("companyQuery" in f) {
        const k = await this.resolveCompany(f.companyQuery);
        const exakt = k.find((x) => x.name.toLowerCase() === f.companyQuery.trim().toLowerCase()) ?? (k.length === 1 ? k[0] : undefined);
        if (!exakt) {
          fehler.push({ firma: null, status: "error", error: `Firma nicht eindeutig: „${f.companyQuery}“ (${k.slice(0, 3).map((x) => x.name).join(", ") || "kein Treffer"})` });
          continue;
        }
        scopes.push({ companyId: exakt.companyId, companyName: exakt.name });
      } else scopes.push(f);
    }
    const fertig: Array<{ firma: CompanyScope | null; status: string; summary?: string; error?: string; executionId?: string }> = [...fehler];
    const queue = [...scopes];
    const worker = async (): Promise<void> => {
      for (;;) {
        const company = queue.shift();
        if (!company) return;
        try {
          const ex = await this.run(def.id, { trigger: opts.trigger, dryRun: opts.dryRun, company });
          fertig.push({ firma: ex.scope ?? company, status: ex.status, summary: ex.summary, error: ex.error, executionId: ex.id });
        } catch (err) {
          fertig.push({ firma: company, status: "error", error: err instanceof Error ? err.message : String(err) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
    this.deps.audit({ action: "workflow.batch", severity: "info", summary: `Workflow „${def.name}“ fuer ${scopes.length} Firmen gestartet (${fertig.filter((f) => f.status === "success").length} erfolgreich)`, metadata: { workflowId: def.id, firmen: scopes.length } });
    return { gestartet: scopes.length, fertig };
  }

  /** Firma per Name suchen (ueber das company_search-Tool). */
  async resolveCompany(query: string): Promise<Array<{ companyId: string; name: string; ort: string | null }>> {
    const tool = this.deps.registry.get("company_search");
    if (!tool) throw new Error("Firmensuche nicht verfuegbar.");
    const ctx = {
      signal: new AbortController().signal,
      log: () => {},
      ui: undefined as unknown as import("../agent/ui-bridge").UiBridge,
      autonomousMode: true,
    };
    const r = (await tool.run(tool.parseArgs({ q: query, limit: 10 }), ctx)) as { matches?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>>; results?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
    const rows = Array.isArray(r) ? r : (r.matches ?? r.items ?? r.results ?? []);
    return rows
      .map((row) => ({
        companyId: String(row.companyId ?? row.id ?? ""),
        name: String(row.name ?? row.legalName ?? ""),
        ort: (row.city as string | undefined) ?? (row.location as string | undefined) ?? (row.ort as string | undefined) ?? null,
      }))
      .filter((x) => x.companyId && x.name);
  }

  cancel(executionId: string): boolean {
    if (this.runner.cancel(executionId)) return true;
    for (const w of this.store.list()) {
      const ex = this.store.getExecution(w.id, executionId);
      if (ex?.status === "waiting") {
        this.runner.cancelWaiting(ex);
        return true;
      }
    }
    return false;
  }

  /** v0.1.610 — wartende Laeufe (passives Warten auf Vorgaenge) weiterfuehren. */
  async continueWaitingAll(): Promise<number> {
    let n = 0;
    for (const w of this.store.list()) {
      for (const ex of this.store.listExecutions(w.id, 30)) {
        if (ex.status !== "waiting") continue;
        const def = this.store.get(w.id);
        if (!def) continue;
        const r = await this.runner.continueWaiting(def, ex).catch((err) => {
          this.deps.audit({ action: "workflow.run.error", severity: "error", summary: `Workflow „${w.name}“: Weiterfuehren fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`, metadata: { workflowId: w.id, executionId: ex.id } });
          return null;
        });
        if (r) n++;
      }
    }
    return n;
  }

  executions(workflowId: string, limit = 50): WorkflowExecution[] {
    const running = this.runner.runningExecutions().filter((e) => e.workflowId === workflowId);
    const stored = this.store.listExecutions(workflowId, limit).filter((e) => !running.some((r) => r.id === e.id));
    return [...running, ...stored].slice(0, limit);
  }

  /**
   * Lage fuer die Heute-Liste: was in den naechsten 30 Minuten startet, was gerade
   * laeuft oder wartet und was in den letzten 30 Minuten endete.
   */
  lage(jetzt = Date.now()): HeuteAblaeufe {
    if (!this.deps.featureEnabled()) return HEUTE_ABLAEUFE_LEER;
    const definitionen = this.store.list();
    const running = this.runner.runningExecutions();
    const laeuft = new Set(running.map((r) => r.id));
    const wartend = this.wartendeLaeufe(laeuft);
    const seit = jetzt - HEUTE_ABLAUF_MINUTEN * 60_000;
    const beendet = definitionen.flatMap((w) => this.store.executionsSince(w.id, seit)).filter((ex) => !laeuft.has(ex.id));
    return ablaufLage({
      definitionen,
      unterwegs: [...running, ...wartend],
      beendet,
      naechsterStart: (w) => {
        if (!w.enabled || w.trigger.kind !== "schedule" || this.blockedReason(w)) return null;
        return this.nextRunAt(w, () => this.letzterStartMs(w.id));
      },
      jetzt,
    });
  }

  /** Laeufe mit Status „wartet“, frisch von der Platte (ohne die, die gerade im Prozess laufen). */
  private wartendeLaeufe(laeuft: ReadonlySet<string> = new Set()): WorkflowExecution[] {
    if (!this.wartende) {
      this.wartende = new Map();
      for (const w of this.store.list()) for (const ex of this.store.listExecutions(w.id, 30)) if (ex.status === "waiting") this.wartende.set(ex.id, w.id);
    }
    const out: WorkflowExecution[] = [];
    for (const [id, workflowId] of [...this.wartende]) {
      if (laeuft.has(id)) continue;
      // Frisch lesen: Fortschritt (Firmen fertig/offen) schreibt der Zeitplaner ohne Ereignis.
      const ex = this.store.getExecution(workflowId, id);
      if (ex?.status === "waiting") out.push(ex);
      else this.wartende.delete(id);
    }
    return out;
  }

  /** Alles, was gerade unterwegs ist: arbeitende, auf Freigabe wartende und auf einen Vorgang wartende Laeufe. */
  unterwegs(workflowId?: string): WorkflowExecution[] {
    const running = this.runner.runningExecutions();
    const alle = [...running, ...this.wartendeLaeufe(new Set(running.map((r) => r.id)))];
    return workflowId ? alle.filter((e) => e.workflowId === workflowId) : alle;
  }

  /** Laeufe abbrechen (Chat-Werkzeug workflow_cancel); liefert die tatsaechlich abgebrochenen. */
  abbrechen(laeufe: WorkflowExecution[]): WorkflowExecution[] {
    return laeufe.filter((ex) => this.cancel(ex.id));
  }

  /** v0.1.612 — Historie ueber alle Workflows (Laeufe-Seite). */
  executionsAll(opts: { status?: string; workflowId?: string; sinceDays?: number; limit?: number } = {}): WorkflowExecution[] {
    const limit = Math.min(1000, Math.max(1, opts.limit ?? 200));
    const grenze = opts.sinceDays && opts.sinceDays > 0 ? Date.now() - opts.sinceDays * 86_400_000 : 0;
    const running = this.runner.runningExecutions();
    const out: WorkflowExecution[] = [];
    for (const w of this.store.list()) {
      if (opts.workflowId && w.id !== opts.workflowId) continue;
      const stored = this.store.listExecutions(w.id, 500).filter((e) => !running.some((r) => r.id === e.id));
      for (const e of [...running.filter((r) => r.workflowId === w.id), ...stored]) {
        if (opts.status && e.status !== opts.status) continue;
        if (grenze && Date.parse(e.startedAt) < grenze) continue;
        out.push(e);
      }
    }
    out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return out.slice(0, limit);
  }

  /** Laeufe, die in einem Zeitraum gestartet sind, neueste zuerst (alle Workflows oder einer), ohne Obergrenze. */
  executionsZwischen(vonMs: number, bisMs: number, workflowId?: string): WorkflowExecution[] {
    const running = this.runner.runningExecutions();
    const laeuft = new Set(running.map((r) => r.id));
    return [...running, ...this.store.list().flatMap((w) => (workflowId && w.id !== workflowId ? [] : this.store.executionsSince(w.id, vonMs))).filter((e) => !laeuft.has(e.id))]
      .filter((e) => (!workflowId || e.workflowId === workflowId) && Date.parse(e.startedAt) >= vonMs && Date.parse(e.startedAt) <= bisMs)
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }

  /** Alle Laeufe, die seit einem Zeitpunkt geschrieben haben (auch aeltere, die da noch liefen); fuer den Verlauf der Heute-Liste. */
  laeufeSeit(seitMs: number): WorkflowExecution[] {
    return this.store.list().flatMap((w) => this.store.executionsSince(w.id, seitMs));
  }

  /** v0.1.612 — Lauf mit denselben Eingaben (Firma, Start-Items) erneut starten. */
  async rerun(workflowId: string, executionId: string): Promise<{ gestartet: boolean; executionId?: string; error?: string }> {
    const ex = this.execution(workflowId, executionId);
    if (!ex) return { gestartet: false, error: "Lauf nicht gefunden." };
    const start = Object.entries(ex.nodeRuns).find(([name]) => this.store.get(workflowId)?.nodes.find((n) => n.name === name)?.type === "trigger")?.[1]?.at(-1)?.output?.[0];
    try {
      const r = await this.run(workflowId, {
        trigger: "manual",
        dryRun: ex.dryRun,
        ...(ex.scope ? { company: ex.scope } : {}),
        ...(start && start.length > 0 ? { inputItems: start } : {}),
      });
      return { gestartet: true, executionId: r.id };
    } catch (err) {
      return { gestartet: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  execution(workflowId: string, executionId: string): WorkflowExecution | null {
    return this.runner.runningExecutions().find((e) => e.id === executionId) ?? this.store.getExecution(workflowId, executionId);
  }

  // ---- Freigaben -------------------------------------------------------------

  approvals(status: WorkflowApproval["status"] | "all" = "open"): WorkflowApproval[] {
    const all = this.store.listApprovals();
    return (status === "all" ? all : all.filter((a) => a.status === status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  decideApproval(approvalId: string, approved: boolean, note?: string, immer = false): boolean {
    return this.runner.resolveApproval(approvalId, approved, note, immer);
  }

  // ---- Trigger ---------------------------------------------------------------

  /** W4-Haken: interne Ereignisse starten passende Workflows. */
  async emitEvent(event: WorkflowEventKind, payload: Record<string, unknown>): Promise<void> {
    if (!this.deps.isSignedIn() || !this.deps.featureEnabled()) return;
    for (const w of this.store.list()) {
      if (!w.enabled || w.trigger.kind !== "event" || w.trigger.event !== event) continue;
      if (w.trigger.filter && !matchesFilter(payload, w.trigger.filter, this.deps.dienste?.() ?? [])) continue;
      // Ein Lauf je Firma: das Ereignis muss eine Firma tragen (companyId oder discoveryId).
      const company: CompanyScope | undefined =
        typeof payload.companyId === "string" && payload.companyId
          ? { companyId: payload.companyId, companyName: typeof payload.companyName === "string" ? payload.companyName : undefined, ...(typeof payload.transactionId === "string" ? { transactionId: payload.transactionId } : {}) }
          : typeof payload.discoveryId === "string"
            ? { discoveryId: payload.discoveryId, companyName: typeof payload.name === "string" ? payload.name : undefined }
            : undefined;
      if ((w.settings.scope ?? "company") === "company" && !company) {
        this.deps.audit({ action: "workflow.run.skipped", severity: "warning", summary: `Workflow „${w.name}“ (Ereignis ${event}) uebersprungen: Ereignis traegt keine Firma`, metadata: { workflowId: w.id, event } });
        continue;
      }
      void this.run(w.id, { trigger: "event", inputItems: [{ json: payload }], company }).catch((err) =>
        this.deps.audit({ action: "workflow.run.error", severity: "error", summary: `Workflow „${w.name}“ (Ereignis ${event}) nicht gestartet: ${err instanceof Error ? err.message : String(err)}`, metadata: { workflowId: w.id } }),
      );
    }
  }

  /** Firmen fuer einen Zeitplan-Lauf: feste Liste + dynamische Quelle. */
  async resolveCompanySource(w: WorkflowDefinition): Promise<CompanyScope[]> {
    if (w.trigger.kind !== "schedule") return [];
    const out: CompanyScope[] = (w.trigger.companyIds ?? []).map((companyId) => ({ companyId }));
    const src = w.trigger.companySource;
    if (!src || src.kind === "list") return out;
    if (src.kind === "radarHot") {
      const tool = this.deps.registry.get("discovery_candidates");
      if (!tool) throw new Error("discovery_candidates nicht verfuegbar");
      const r = (await tool.run(tool.parseArgs({ limit: 200 }), this.leseKontext())) as { rows?: Array<Record<string, unknown>>; candidates?: Array<Record<string, unknown>> };
      const rows = r.rows ?? r.candidates ?? [];
      const min = src.minScore ?? 70;
      for (const row of rows) {
        const score = typeof row.matchScore === "number" ? row.matchScore : null;
        if (score === null || score < min) continue;
        // Umsetzungskatalog 2026-12-13 (B6): „neu“ heisst nicht in Meine Firmen, nicht „ohne Registerzuordnung“.
        if (src.nurNeue !== false && row.inMeinerListe === true) continue;
        if (typeof row.discoveryId === "string") out.push({ discoveryId: row.discoveryId, companyName: typeof row.name === "string" ? row.name : undefined });
      }
      return out;
    }
    if (src.kind === "transaction") {
      const r = { items: await fetchAllTransactionEntities(this.deps.gatewayRequest, src.transactionId) };
      for (const e of r.items ?? []) if (e.companyId && (e.state === undefined || e.state === "completed")) out.push({ companyId: e.companyId });
      return out;
    }
    if (src.kind === "strecke") {
      if (!src.streckeId) throw new Error("Firmenquelle „Strecke“ ohne Strecke");
      const limit = Math.min(src.limit ?? 100, 500);
      const id = encodeURIComponent(src.streckeId);
      if (src.stufe) {
        // Leads, fuer die AVA diese Stufe heute vorbereiten muss.
        const r = await this.deps.gatewayRequest<{ items?: Array<{ lead: { companyId: string; companyName?: string | null } }> }>(`/v1/kontaktstrecke/faellig?streckeId=${id}&stufe=${encodeURIComponent(src.stufe)}&zustand=vorbereiten&limit=${limit}`);
        for (const f of r.items ?? []) out.push({ companyId: f.lead.companyId, ...(f.lead.companyName ? { companyName: f.lead.companyName } : {}) });
        return out;
      }
      // Zur Pruefung nur, wer jetzt weiterkommt; wer auf einen Abruf wartet, braucht keinen Lauf.
      const portal = portalStand();
      const pfad =
        (src.status ?? "pruefung") === "pruefung"
          ? `/v1/kontaktstrecke/pruefbar?streckeId=${id}&limit=${Math.min(limit, 100)}${portal ? `&portalFrei=${portal.frei}&portalOffen=${portal.offen}` : ""}`
          : null;
      const r = await this.deps.gatewayRequest<{ items?: Array<{ companyId: string; companyName?: string | null }> }>(pfad ?? `/v1/kontaktstrecke/leads?streckeId=${id}&status=${src.status ?? "pruefung"}&mitglied=ich&limit=${limit}`);
      for (const l of r.items ?? []) out.push({ companyId: l.companyId, ...(l.companyName ? { companyName: l.companyName } : {}) });
      return out;
    }
    if (src.kind === "allCompanies") {
      const limit = Math.min(src.limit ?? 200, 500);
      let page = 1;
      while (out.length < limit) {
        const r = await this.deps.gatewayRequest<{ companies?: Array<{ companyId: string; name?: string; zustand?: string }> }>(`/v1/companies/matrix?pageNumber=${page}&pageSize=100`);
        const rows = r.companies ?? [];
        // P10: ruhende Firmen laufen nicht durch Workflows.
        for (const c of rows) if (out.length < limit && c.zustand !== "ruhend") out.push({ companyId: c.companyId, companyName: c.name });
        if (rows.length < 100) break;
        page++;
      }
      return out;
    }
    return out;
  }

  private leseKontext(): import("../agent/types").ToolContext {
    return { signal: new AbortController().signal, log: () => {}, ui: undefined as unknown as import("../agent/ui-bridge").UiBridge, autonomousMode: true };
  }

  private nextRunAt(w: WorkflowDefinition, letzterStart: () => number): string | null {
    if (!w.enabled || w.trigger.kind !== "schedule") return null;
    if (istLeadPruefung(w.trigger)) return new Date(Math.max(Date.now(), (this.pruefRunden.get(w.id) ?? 0) + PRUEFRUNDE_MS)).toISOString();
    return naechsterZeitplanStart(w.trigger, this.zeitplanLage(w, letzterStart));
  }

  /** Start der juengsten Ausfuehrung (ms), 0 ohne. */
  private letzterStartMs(workflowId: string): number {
    const last = this.store.listExecutions(workflowId, 1)[0];
    return last ? Date.parse(last.startedAt) : 0;
  }

  private zeitplanLage(w: WorkflowDefinition, letzterStart: () => number, jetzt = new Date()): ZeitplanLage {
    let gelesen: number | null = null;
    return {
      jetzt,
      letzterStart: () => (gelesen ??= letzterStart()),
      stand: this.store.getZeitplanStand(w.id),
      geaendertAt: w.updatedAt,
    };
  }

  private async tick(): Promise<void> {
    wachVermerken();
    if (!this.deps.isSignedIn() || !this.deps.featureEnabled()) return;
    await this.continueWaitingAll();
    const now = Date.now();
    for (const w of this.store.list()) {
      if (!w.enabled || w.trigger.kind !== "schedule" || this.runner.isRunning(w.id)) continue;
      // Eine Runde dieses Workflows laeuft noch (der Takt kommt jede Minute, auch waehrend einer Runde).
      if (this.zeitplanRunden.has(w.id)) continue;
      if (this.blockedReason(w)) continue;
      const t = w.trigger;
      if (istLeadPruefung(t)) {
        if (now - (this.pruefRunden.get(w.id) ?? 0) < PRUEFRUNDE_MS) continue;
        this.pruefRunden.set(w.id, now);
        this.zeitplanRunden.add(w.id);
        try {
          await this.pruefRunde(w);
        } finally {
          this.zeitplanRunden.delete(w.id);
        }
        continue;
      }
      // Uhrzeit ohne Nachholen nur im Fenster danach, mit Nachholen bis Mitternacht (workflows/zeitplan.ts).
      const faellig = zeitplanFaellig(t, this.zeitplanLage(w, () => this.letzterStartMs(w.id), new Date(now)));
      if (!faellig.faellig) continue;
      const termin = faellig.termin?.toISOString();
      const nachgeholt = faellig.nachgeholt && termin ? termin : undefined;
      const terminText = faellig.termin ? `${String(faellig.termin.getHours()).padStart(2, "0")}:${String(faellig.termin.getMinutes()).padStart(2, "0")}` : "";
      this.zeitplanRunden.add(w.id);
      try {
        await this.zeitplanRunde(w, { now, termin, nachgeholt, terminText });
      } finally {
        this.zeitplanRunden.delete(w.id);
      }
    }
  }

  /** Lead-Pruefung einer Strecke: ein Lauf je Lead, der jetzt weiterkommt. Gibt es keinen, geschieht nichts. */
  private async pruefRunde(w: WorkflowDefinition): Promise<void> {
    try {
      for (const company of await this.resolveCompanySource(w)) {
        if (!this.store.get(w.id)?.enabled) break;
        await this.run(w.id, { trigger: "schedule", company });
      }
    } catch (err) {
      this.deps.audit({ action: "workflow.run.error", severity: "error", summary: `Workflow „${w.name}“ (Zeitplan): ${err instanceof Error ? err.message : String(err)}`, metadata: { workflowId: w.id } });
    }
  }

  /** Eine Runde eines faelligen Zeitplans: je Firma ein Lauf (oder einer ohne Firma). */
  private async zeitplanRunde(w: WorkflowDefinition, r: { now: number; termin?: string; nachgeholt?: string; terminText: string }): Promise<void> {
    if (w.trigger.kind !== "schedule") return;
    const t = w.trigger;
    const { now, termin, nachgeholt } = r;
    const vermerken = (fertig: boolean, fehler = false): void => {
      if (!termin) return; // Intervall: kein Termin, keine Runde zu vermerken
      this.store.saveZeitplanStand(w.id, { termin, fertig, ...(fehler ? { fehlerAt: new Date().toISOString() } : {}) });
    };
    if (nachgeholt) {
      this.deps.audit({ action: "workflow.schedule.nachgeholt", severity: "info", summary: `Workflow „${w.name}“: Zeitplan nachgeholt (Termin ${r.terminText})`, metadata: { workflowId: w.id, termin } });
    }
    // Ein Lauf je Firma: Firmen aus fester Liste und/oder dynamischer Quelle.
    const scopePflicht = (w.settings.scope ?? "company") === "company";
    let firmen: CompanyScope[] = [];
    try {
      firmen = scopePflicht ? await this.resolveCompanySource(w) : [];
    } catch (err) {
      this.deps.audit({ action: "workflow.run.error", severity: "error", summary: `Workflow „${w.name}“ (Zeitplan): Firmenquelle nicht lesbar — ${err instanceof Error ? err.message : String(err)}`, metadata: { workflowId: w.id } });
      // Mit Nachholen neuer Versuch nach einer Pause statt jede Minute bis Mitternacht.
      vermerken(false, true);
      return;
    }
    if (scopePflicht && firmen.length === 0) {
      this.deps.audit({ action: "workflow.run.skipped", severity: "warning", summary: `Workflow „${w.name}“ (Zeitplan) uebersprungen: keine Firmen (Trigger ohne companyIds/companySource oder Quelle leer)`, metadata: { workflowId: w.id } });
      vermerken(true);
      return;
    }
    vermerken(false);
    // Firmen, die in diesem Zeitfenster schon liefen, ueberspringen (Zeitplan-Idempotenz). Auch eine
    // unterbrochene Runde, die das Nachholen fortsetzt, startet so nur die noch offenen Firmen.
    const state = this.store.getState(w.id);
    const fensterMs = t.intervalMinutes ? t.intervalMinutes * 60_000 : 20 * 3600_000;
    const offen = firmen.filter((f) => {
      const key = f.companyId ? `companyId:${f.companyId}` : `discoveryId:${f.discoveryId}`;
      const last = state.scopeRuns[key];
      return !last || now - Date.parse(last) >= fensterMs;
    });
    try {
      if (!scopePflicht) {
        await this.run(w.id, { trigger: "schedule", nachgeholt });
      } else {
        for (const company of offen.slice(0, 100)) {
          if (!this.store.get(w.id)?.enabled) break;
          await this.run(w.id, { trigger: "schedule", company, nachgeholt });
        }
      }
    } catch (err) {
      this.deps.audit({ action: "workflow.run.error", severity: "error", summary: `Workflow „${w.name}“ (Zeitplan) nicht gestartet: ${err instanceof Error ? err.message : String(err)}`, metadata: { workflowId: w.id } });
    }
    vermerken(true);
  }
}

/** `dienste`: verbundene Dienste. Ein Filter nennt den Dienst beim Namen, das Ereignis traegt den Kurznamen („compleadly“ und „compleadly2“). */
export function matchesFilter(payload: Record<string, unknown>, filter: Record<string, unknown>, dienste: ReadonlyArray<{ id: string; name: string; slug: string }> = []): boolean {
  return Object.entries(filter).every(([k, v]) => {
    const actual = String(payload[k]);
    return (Array.isArray(v) ? v : [v]).some((soll) => String(soll) === actual || (k === "dienst" && istDienstGemeint(dienste, String(soll), actual)));
  });
}

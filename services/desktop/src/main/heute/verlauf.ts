// Verlauf der Uebergaben an die Heute-Liste (PM-2026-0097).
//
// Die Liste selbst zeigt nur, was JETZT dran ist. Fuer „was kam letzte Woche auf die Liste, und
// was wurde daraus?“ schreibt der Dienst jede Uebergabe mit (userData/heute/uebergaben.json):
// Person, Firma, Zeitpunkt, Lauf, neu/aufgefrischt/wieder offen/uebersprungen. Den heutigen Stand
// liest er dazu frisch aus den Eintraegen.
//
// Fuer die Zeit davor (`seit` = erste Zeile dieser Datei) kommen die Uebergaben aus den
// gespeicherten Workflow-Laeufen: Die Ausgabe des Schritts heute_vormerken enthaelt je Person eine
// Zeile. Beide Quellen ueberschneiden sich nicht, darum gibt es keine Doppel.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as yup from "yup";
import type { HeuteUebergabe, HeuteVormerkErgebnis, HeuteVormerkQuelle } from "../../shared/heute-types";
import type { WorkflowExecution } from "../../shared/workflow-types";

const TAG_MS = 86_400_000;
export const VERLAUF_TAGE = 120;
const HOECHSTENS = 10_000;
const STATUS = ["angelegt", "aufgefrischt", "wieder_offen", "uebersprungen"] as const;

const zeileSchema = yup.object({
  status: yup.string().oneOf([...STATUS]).required(),
  companyId: yup.string().trim().min(1).required(),
  companyName: yup.string().nullable().optional(),
  person: yup.string().nullable().optional(),
  grund: yup.string().nullable().optional(),
  id: yup.string().nullable().optional(),
});

const gespeichertSchema = yup.object({
  am: yup.string().required().test("datum", (v) => Number.isFinite(Date.parse(v ?? ""))),
  quelle: yup.object({ art: yup.string().oneOf(["workflow", "chat"]).required() }).required(),
  companyId: yup.string().required(),
  status: yup.string().oneOf([...STATUS]).required(),
});

function zeile(am: string, quelle: HeuteVormerkQuelle, x: Pick<HeuteVormerkErgebnis, "status" | "companyId"> & { companyName?: string | null; person?: string | null; grund?: string | null; id?: string | null }): HeuteUebergabe {
  return {
    am,
    quelle,
    companyId: x.companyId,
    companyName: x.companyName || x.companyId,
    person: x.person ?? null,
    status: x.status,
    ...(x.grund ? { grund: x.grund } : {}),
    ...(x.id ? { eintragId: x.id } : {}),
  };
}

/** Uebergaben aus den Ausgaben der Schritte heute_vormerken; Trockenlaeufe haben nichts uebergeben. */
export function uebergabenAusLaeufen(laeufe: WorkflowExecution[]): HeuteUebergabe[] {
  const out: HeuteUebergabe[] = [];
  for (const ex of laeufe) {
    if (ex.dryRun) continue;
    const quelle: HeuteVormerkQuelle = { art: "workflow", workflowId: ex.workflowId, workflowName: ex.workflowName, executionId: ex.id };
    const schritte = ex.snapshot?.nodes.filter((n) => n.type === "tool" && n.parameters["tool"] === "heute_vormerken").map((n) => n.name);
    for (const [name, runs] of Object.entries(ex.nodeRuns ?? {})) {
      // Ohne gespeicherten Aufbau (sehr alte Laeufe) entscheidet die Form der Ausgabe.
      if (schritte && !schritte.includes(name)) continue;
      for (const run of runs) {
        if (run.status !== "success") continue;
        for (const it of (run.output ?? []).flat()) {
          if (!zeileSchema.isValidSync(it?.json)) continue;
          out.push(zeile(run.finishedAt ?? run.startedAt, quelle, it.json as unknown as HeuteVormerkErgebnis));
        }
      }
    }
  }
  return out;
}

export class UebergabenSpeicher {
  private readonly path: string;
  private daten: { seit: string; zeilen: HeuteUebergabe[] } | null = null;

  constructor(
    private readonly dir: string,
    private readonly jetzt: () => number,
    private readonly log?: (m: string) => void,
  ) {
    this.path = join(dir, "uebergaben.json");
  }

  private lade(): { seit: string; zeilen: HeuteUebergabe[] } {
    if (this.daten) return this.daten;
    try {
      if (existsSync(this.path)) {
        const roh = JSON.parse(readFileSync(this.path, "utf8")) as { seit?: unknown; zeilen?: unknown };
        if (typeof roh.seit === "string" && Number.isFinite(Date.parse(roh.seit)) && Array.isArray(roh.zeilen)) {
          this.daten = { seit: roh.seit, zeilen: roh.zeilen.filter((z): z is HeuteUebergabe => gespeichertSchema.isValidSync(z)) };
          return this.daten;
        }
      }
    } catch (err) {
      this.log?.(`[heute] Verlauf nicht lesbar, beginne neu: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.daten = { seit: new Date(this.jetzt()).toISOString(), zeilen: [] };
    return this.daten;
  }

  /** Ab hier ist der Verlauf vollstaendig; davor gelten die gespeicherten Laeufe. */
  seit(): string {
    return this.lade().seit;
  }

  zeilen(): HeuteUebergabe[] {
    return this.lade().zeilen;
  }

  merke(quelle: HeuteVormerkQuelle, ergebnisse: HeuteVormerkErgebnis[]): void {
    if (ergebnisse.length === 0) return;
    const d = this.lade();
    const jetzt = this.jetzt();
    const am = new Date(jetzt).toISOString();
    for (const x of ergebnisse) if (x.companyId) d.zeilen.push(zeile(am, quelle, x));
    d.zeilen = d.zeilen.filter((z) => jetzt - Date.parse(z.am) < VERLAUF_TAGE * TAG_MS).slice(-HOECHSTENS);
    try {
      mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(d), "utf8");
      renameSync(tmp, this.path);
    } catch (err) {
      this.log?.(`[heute] Verlauf nicht gespeichert: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

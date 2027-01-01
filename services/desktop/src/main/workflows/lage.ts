// Lage der Ablaeufe fuer die Heute-Liste: was gleich startet, was laeuft und was
// eben fertig wurde. Reine Berechnung aus Definitionen und Laeufen, damit sie ohne
// Laufzeit pruefbar ist; die Daten sammelt WorkflowService.lage().

import type { WorkflowDefinition, WorkflowExecution, WorkflowNode } from "../../shared/workflow-types";
import { HEUTE_ABLAUF_MINUTEN, type HeuteAblaeufe, type HeuteAblaufFertig, type HeuteAblaufLaufend } from "../../shared/heute-types";
import { lesbarerFehler } from "../transaction-pipeline";
import { engstelleText, ersteEngstelle } from "./engstelle";
import { unvollstaendigText } from "../../shared/workflow-types";

const HOECHSTENS_LAUFEND = 4;
const HOECHSTENS_KUERZLICH = 4;
const HOECHSTENS_ANSTEHEND = 3;

/** Schritte, die als Arbeit zaehlen: ohne Start, Notizen und abgeschaltete Schritte. */
function zaehlbar(nodes: WorkflowNode[]): WorkflowNode[] {
  return nodes.filter((n) => n.type !== "trigger" && n.type !== "note" && !n.disabled);
}

/**
 * Fehler eines Laufs als ein Satz, den man ohne Workflow-Wissen versteht:
 * der Schritt getrennt von der Ursache, technische Anhaengsel weg.
 */
export function lesbarerLaufFehler(roh: string | undefined): { schritt: string | null; text: string } {
  let text = (roh ?? "").trim();
  let schritt: string | null = null;
  // Der Runner stellt den Schritt voran; bei Unter-Workflows mehrfach. Der innerste Schritt zaehlt.
  for (let i = 0; i < 4; i++) {
    const m = /^Node „([^“]+)“:\s*([\s\S]*)$/.exec(text);
    if (!m) break;
    schritt = m[1]!;
    text = m[2]!.trim();
  }
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|network ?error/i.test(text)) text = "Die Verbindung zum Dienst ist fehlgeschlagen. Beim nächsten Lauf versuche ich es erneut.";
  else if (/\b(401|403)\b|unauthorized|forbidden/i.test(text)) text = "Der Zugang wurde abgelehnt. Bitte prüfe die Anmeldung oder die Verbindung zu diesem Dienst.";
  else if (/\b429\b|rate.?limit|too many requests/i.test(text)) text = "Der Dienst hat wegen zu vieler Anfragen abgelehnt. Später klappt es meist wieder.";
  else if (/\b50[0234]\b|internal server error|bad gateway|service unavailable/i.test(text)) text = "Der Dienst war gerade nicht erreichbar.";
  else text = lesbarerFehler(text.replace(/\bWarten-Node\b/g, "Warten-Schritt").replace(/\b(Sub-)?Node\b/g, "Schritt")).replace(/\s+—\s+/g, ": ");
  if (!text) text = "Der Lauf ist ohne Fehlermeldung abgebrochen.";
  return { schritt, text };
}

function laufend(ex: WorkflowExecution, def: WorkflowDefinition | null): HeuteAblaufLaufend {
  const nodes = zaehlbar(ex.snapshot?.nodes ?? def?.nodes ?? []);
  const namen = new Set(nodes.map((n) => n.name));
  let fertig = 0;
  let aktuell: { name: string; seit: string } | null = null;
  for (const [name, runs] of Object.entries(ex.nodeRuns)) {
    if (!namen.has(name)) continue;
    const r = runs.at(-1);
    if (!r) continue;
    if (r.status === "running" || r.status === "paused") {
      if (!aktuell || r.startedAt > aktuell.seit) aktuell = { name, seit: r.startedAt };
    } else fertig++;
  }
  const wartet = ex.status === "waiting" && ex.waiting;
  const freigabe = ex.pausedAt?.reason === "confirmation";
  return {
    executionId: ex.id,
    workflowId: ex.workflowId,
    name: ex.workflowName,
    firma: ex.scope?.companyName ?? null,
    seit: ex.startedAt,
    zustand: wartet ? "wartet" : freigabe ? "freigabe" : "laeuft",
    schritt: wartet ? ex.waiting!.node : (ex.pausedAt?.node ?? aktuell?.name ?? null),
    // Der Warten-Schritt selbst ist noch nicht abgeschlossen, solange Firmen fehlen.
    fertig: Math.min(wartet && namen.has(ex.waiting!.node) ? Math.max(0, fertig - 1) : fertig, Math.max(0, nodes.length - 1)),
    gesamt: nodes.length,
    ...(wartet ? { firmenFertig: ex.waiting!.fertig ?? ex.waiting!.weitergegeben.length, firmenOffen: ex.waiting!.offen ?? 0 } : {}),
  };
}

export interface AblaufLageEingabe {
  definitionen: WorkflowDefinition[];
  /** Laeufe, die gerade arbeiten oder warten (Status running, paused, waiting). */
  unterwegs: WorkflowExecution[];
  /** Laeufe, die im Fenster endeten (Status success oder error); andere werden ignoriert. */
  beendet: WorkflowExecution[];
  /** Naechster geplanter Start je Workflow (ISO) oder null. */
  naechsterStart: (def: WorkflowDefinition) => string | null;
  jetzt: number;
}

export function ablaufLage(e: AblaufLageEingabe): HeuteAblaeufe {
  const fenster = HEUTE_ABLAUF_MINUTEN * 60_000;
  const defs = new Map(e.definitionen.map((d) => [d.id, d]));
  // Probelaeufe aus dem Editor gehoeren nicht auf die Liste.
  const echt = (ex: WorkflowExecution): boolean => !ex.dryRun && ex.trigger !== "test";

  const unterwegs = e.unterwegs.filter(echt).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const amLaufen = new Set(unterwegs.map((x) => x.workflowId));

  const anstehend = e.definitionen
    .filter((d) => d.enabled && !amLaufen.has(d.id))
    .map((d) => ({ workflowId: d.id, name: d.name, um: e.naechsterStart(d) }))
    .filter((a): a is { workflowId: string; name: string; um: string } => typeof a.um === "string" && Date.parse(a.um) - e.jetzt <= fenster && Date.parse(a.um) >= e.jetzt - 60_000)
    .sort((a, b) => a.um.localeCompare(b.um))
    .slice(0, HOECHSTENS_ANSTEHEND);

  // Eben fertig: je Workflow und Ergebnis EINE Zeile, damit ein Stapel von 40 Laeufen die Liste nicht flutet.
  const gruppen = new Map<string, HeuteAblaufFertig>();
  for (const ex of e.beendet.filter(echt)) {
    if (ex.status !== "success" && ex.status !== "error") continue;
    const ende = ex.finishedAt ?? ex.startedAt;
    if (e.jetzt - Date.parse(ende) > fenster) continue;
    const ergebnis = ex.status === "success" ? "erfolg" : "fehler";
    const schluessel = `${ex.workflowId}:${ergebnis}`;
    const bisher = gruppen.get(schluessel);
    if (bisher && bisher.beendetAm >= ende) {
      bisher.anzahl++;
      continue;
    }
    const f = ergebnis === "fehler" ? lesbarerLaufFehler(ex.error) : null;
    // Erfolgreich beendet, aber ein Schritt hat alles verworfen (z. B. keine Mail verschickt).
    const unvollstaendig = ergebnis === "erfolg" ? unvollstaendigText(ex.unvollstaendig) : null;
    const enge = ergebnis === "erfolg" ? ersteEngstelle(ex, ex.snapshot?.nodes ?? defs.get(ex.workflowId)?.nodes ?? []) : null;
    gruppen.set(schluessel, {
      workflowId: ex.workflowId,
      name: defs.get(ex.workflowId)?.name ?? ex.workflowName,
      executionId: ex.id,
      ergebnis,
      anzahl: (bisher?.anzahl ?? 0) + 1,
      beendetAm: ende,
      schritt: f?.schritt ?? null,
      text: f?.text ?? (unvollstaendig ? `${unvollstaendig}.` : null) ?? (enge ? `${engstelleText(enge)}.` : null),
    });
  }
  // Fehler zuerst: sie brauchen den Blick eher als ein Erfolg.
  const kuerzlich = [...gruppen.values()].sort((a, b) => (a.ergebnis === b.ergebnis ? b.beendetAm.localeCompare(a.beendetAm) : a.ergebnis === "fehler" ? -1 : 1)).slice(0, HOECHSTENS_KUERZLICH);

  return {
    anstehend,
    laufend: unterwegs.slice(0, HOECHSTENS_LAUFEND).map((ex) => laufend(ex, defs.get(ex.workflowId) ?? null)),
    kuerzlich,
    weitereLaufend: Math.max(0, unterwegs.length - HOECHSTENS_LAUFEND),
  };
}

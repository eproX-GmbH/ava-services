// Abschlussbericht eines Laufs (PM-2026-0123): Welche Firmen sind nicht vollstaendig, und warum?
// Ein Lauf kann durchlaufen und trotzdem Firmen mit gescheiterten oder offenen Schritten weitergeben.
// Hier steht je Vorgang der letzte bekannte Stand; gelingt ein Schritt spaeter doch, faellt die Firma
// beim naechsten Durchgang wieder heraus.

import { lesbarerFehler, STAGE_LABELS, type Stage, type VorgangsBefund } from "../transaction-pipeline";
import type { WorkflowExecution, WorkflowOffeneFirma } from "../../shared/workflow-types";

/** @param weitergegeben Firmen, mit denen der Lauf weitergemacht hat. @param ende Frist um: auch die uebrigen zaehlen. */
export function offeneFirmenAus(b: VorgangsBefund, stufen: Stage[], weitergegeben: Iterable<string>, ende: boolean): Array<Omit<WorkflowOffeneFirma, "transactionId" | "name">> {
  const weiter = new Set(weitergegeben);
  const aus: Array<Omit<WorkflowOffeneFirma, "transactionId" | "name">> = [];
  for (const f of b.firmen) {
    const gescheitert = f.fehlgeschlageneStufen.filter((s) => stufen.includes(s));
    const offen = ende && !f.stufenFertig ? f.offeneStufen.filter((s) => !gescheitert.includes(s)) : [];
    if (!(weiter.has(f.companyId) || (ende && !f.stufenFertig)) || gescheitert.length + offen.length === 0) continue;
    const grund = gescheitert.map((s) => f.fehler[s]).find(Boolean);
    aus.push({
      companyId: f.companyId,
      stufen: [...gescheitert, ...offen].map((s) => STAGE_LABELS[s] ?? s),
      stand: gescheitert.length === 0 ? "offen" : gescheitert.every((s) => f.wiederholungStufen.includes(s)) ? "wiederholung" : "gescheitert",
      ...(grund ? { grund: lesbarerFehler(grund) } : {}),
    });
  }
  return aus;
}

/** Stand dieses Vorgangs am Lauf festhalten; andere Vorgaenge desselben Laufs und bekannte Namen bleiben. */
export function merkeOffeneFirmen(ex: WorkflowExecution, transactionId: string, firmen: Array<Omit<WorkflowOffeneFirma, "transactionId" | "name">>): void {
  const bisher = ex.unvollstaendig ?? [];
  const namen = new Map(bisher.map((f) => [f.companyId, f.name]));
  const neu = [...bisher.filter((f) => f.transactionId !== transactionId), ...firmen.map((f) => ({ ...f, transactionId, ...(namen.get(f.companyId) ? { name: namen.get(f.companyId)! } : {}) }))];
  if (neu.length > 0) ex.unvollstaendig = neu;
  else delete ex.unvollstaendig;
}

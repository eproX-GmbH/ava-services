// Befehle einer Workflow-Freigabe als eigene Telegram-Nachrichten (Befund Joyce 2026-12-03).
//
// Die Freigabe-Meldung nennt "/ja ap_…" und "/nein ap_…" im Fliesstext. Auf dem Handy laesst
// sich aber nur eine ganze Nachricht kopieren, und ein Tipp auf "/ja" schickt den Befehl ohne
// die Kennung. Deshalb folgt je Befehl eine eigene Nachricht, die nur aus dem Befehl besteht:
// antippen oder kopieren, einfuegen, senden.

import type { Alert } from "../../shared/types";

const RANG: Record<string, number> = { ja: 0, nein: 1, immer: 2 };

/** Befehle aus dem Text einer Workflow-Freigabe, je einmal, in der Reihenfolge ja, nein, immer. */
export function freigabeBefehle(alert: Pick<Alert, "kind" | "rationale">): string[] {
  if (alert.kind !== "workflow" || !alert.rationale) return [];
  const gefunden = new Map<string, number>();
  for (const m of alert.rationale.matchAll(/\/(ja|nein|immer) (ap_[A-Za-z0-9-]+)/g)) {
    const befehl = `/${m[1]} ${m[2]}`;
    if (!gefunden.has(befehl)) gefunden.set(befehl, RANG[m[1]!] ?? 9);
  }
  // Stabil: erst nach Kennung gruppiert (Reihenfolge des Auftretens), darin ja, nein, immer.
  const kennungen = [...new Set([...gefunden.keys()].map((b) => b.split(" ")[1]!))];
  return [...gefunden.entries()]
    .sort((a, b) => kennungen.indexOf(a[0].split(" ")[1]!) - kennungen.indexOf(b[0].split(" ")[1]!) || a[1] - b[1])
    .map(([befehl]) => befehl);
}

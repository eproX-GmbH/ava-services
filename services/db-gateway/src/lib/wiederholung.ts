// Wird ein gescheiterter Schritt noch automatisch wiederholt? (PM-2026-0122)
//
// Dieselbe Regel wie in der Wiederholungs-Warteschlange (/transactions/retry-queue/pending):
// gescheitert, nicht aufgegeben, Firma nicht ausgesetzt. nextRetryAt taugt nicht als Merkmal, denn
// der Zeitwaechter (stuck-progress-reaper.ts) laesst es leer, und leer heisst dort "sofort faellig".

export interface GescheiterterSchritt {
  state: string;
  giveUpAt: Date | string | null;
}

export function wirdWiederholt(schritt: GescheiterterSchritt, ausgesetzt: boolean): boolean {
  return schritt.state === "failed" && !schritt.giveUpAt && !ausgesetzt;
}

// Was tun, wenn ein Hintergrunddienst meldet, dass das Gateway sein Zugangs-Token ablehnt (401)?
//
// Befund 2026-12-31 (PM-2026-0117, Import mit 30 Firmen): Jede einzelne Ablehnung startete ALLE
// Dienste neu. Die Firma, an der ein Dienst gerade arbeitete, begann von vorn, wartende
// Gesellschafterlisten gingen verloren, und bei der naechsten Ablehnung wieder.
//
// Die Dienste holen ihr Token selbst alle paar Minuten vom Desktop (auth/plan-token-server.ts).
// Ein Neustart ist deshalb nur noch das letzte Mittel, und nur fuer den betroffenen Dienst:
//   1. Erste Ablehnung: im Hauptprozess ein frisches Token besorgen. Der Dienst holt es sich.
//   2. Danach abwarten, bis die naechste Abholung sicher vorbei ist.
//   3. Wird das Token dann immer noch nachweislich abgelehnt, diesen einen Dienst neu starten,
//      hoechstens alle 30 Minuten.
// "Nachweislich" heisst: Das Gateway nennt den Grund `invalid_token`. Ein blosses "401" schreibt
// der Website-Dienst auch, wenn eine fremde Seite eine Anmeldung verlangt.

/** Abholtakt der Dienste (packages/ai-provider/src/gateway-token.ts, 4 Minuten) plus Reserve. */
export const ABWARTEN_MS = 5 * 60_000;
export const NEUSTART_ABSTAND_MS = 30 * 60_000;

export type AblehnungFolge = "auffrischen" | "abwarten" | "neustart";

export class GatewayAblehnungen {
  private readonly stand = new Map<string, { aufgefrischt: number; neustart: number }>();

  /**
   * @param sicher       Das Gateway hat das Token ausdruecklich abgelehnt (`invalid_token`).
   * @param tokenDienst  Der Dienst kann sich ein frisches Token selbst holen.
   */
  folge(producer: string, o: { sicher: boolean; tokenDienst: boolean }, jetzt: number = Date.now()): AblehnungFolge {
    const s = this.stand.get(producer);
    if (!s || jetzt - s.aufgefrischt >= NEUSTART_ABSTAND_MS) {
      this.stand.set(producer, { aufgefrischt: jetzt, neustart: s?.neustart ?? 0 });
      // Ohne Token-Dienst traegt der Dienst das Token vom Start; nur ein Neustart gibt ihm ein neues.
      if (!o.tokenDienst && o.sicher && jetzt - (s?.neustart ?? 0) >= NEUSTART_ABSTAND_MS) return this.neuStarten(producer, jetzt);
      return "auffrischen";
    }
    if (jetzt - s.aufgefrischt < ABWARTEN_MS || !o.sicher) return "abwarten";
    if (jetzt - s.neustart < NEUSTART_ABSTAND_MS) return "abwarten";
    return this.neuStarten(producer, jetzt);
  }

  private neuStarten(producer: string, jetzt: number): AblehnungFolge {
    this.stand.set(producer, { aufgefrischt: jetzt, neustart: jetzt });
    return "neustart";
  }
}

// ChatGPT-Abo: Rangfolge der Zugaenge und Rueckfall bei erschoepftem Kontingent.
//
// Vorgabe (Joyce 2026-12-16): Zuerst das Abo. Ist sein Kontingent aufgebraucht und ein
// anderer OpenAI-Zugang vorhanden (eigener API-Schluessel, sonst der Schluessel der
// Organisation), laeuft der Aufruf darueber weiter. Nach einer Pause wird das Abo wieder
// versucht; laeuft ein Aufruf darueber durch, ist die Pause vorbei.
//
// Vorher: Der Chat zeigte die Fehlermeldung von OpenAI, Hintergrundaufrufe scheiterten, auch
// wenn ein Schluessel hinterlegt war. Der Schluessel kam erst wieder zum Zug, wenn man die
// ChatGPT-Verbindung trennte.
//
// Dieses Modul ist reine Logik ohne Electron, Speicher und Netz, damit es sich pruefen laesst
// (scripts/test-abo-rueckfall.mts). Verdrahtet wird es in manager.ts und ai-sdk-provider.ts.

/** Pausen nach „Kontingent erschoepft“ (Minuten); jede weitere Meldung in Folge nimmt die naechste Stufe. */
export const ABO_PAUSE_STUFEN_MIN: readonly number[] = [15, 30, 60];
/** Pause nach „zu viele Anfragen“ ohne Kontingent-Code (Minuten). */
export const ABO_PAUSE_TAKT_MIN = 5;
const PAUSE_MINDESTENS_MS = 60_000;
const PAUSE_HOECHSTENS_MS = 6 * 60 * 60_000;

/** Fertiger Satz fuer „Nutzungslimit erreicht“; steht so in der Fehlermeldung und dient als Merkmal. */
export const PLAN_LIMIT_TEXT =
  "Dein ChatGPT-Plan hat sein Nutzungslimit fuer AVA erreicht. Limits verwaltest du unter chatgpt.com/settings/usage (Manage usage).";
/** Code, den der Abo-Abruf einer Kontingent-Antwort mitgibt (openai-subscription-model.ts). */
export const PLAN_LIMIT_CODE = "chatgpt_plan_limit";

export interface AboLimit {
  /** OpenAI meldet ausdruecklich das aufgebrauchte Kontingent, nicht nur „zu viele Anfragen“. */
  kontingent: boolean;
  /** Sekunden bis zum naechsten Versuch, wenn die Antwort sie nennt. */
  retryAfterS?: number;
}

/**
 * Ist dieser Fehler das Limit des ChatGPT-Abos? Nur fuer OpenAI-Aufrufe, die ueber das Abo
 * liefen: Ein 429 des API-Schluessels ist kein Anlass, den Zugang zu wechseln.
 */
export function erkenneAboLimit(a: { kind: string; authMode: "api-key" | "subscription"; text: string; status?: number }): AboLimit | null {
  if (a.kind !== "openai" || a.authMode !== "subscription") return null;
  const text = a.text ?? "";
  const kontingent = text.includes("subscription_sharing_usage_limit_exceeded") || text.includes(PLAN_LIMIT_CODE);
  const takt = a.status === 429 || text.includes(PLAN_LIMIT_TEXT) || /\b429\b|rate[ _-]?limit|too many requests/i.test(text);
  if (!kontingent && !takt) return null;
  const m = /retry[_ -]?after(?:_s)?["']?\s*[:=]?\s*(\d{1,6})/i.exec(text);
  const retryAfterS = m ? Number(m[1]) : undefined;
  return { kontingent, ...(retryAfterS && retryAfterS > 0 ? { retryAfterS } : {}) };
}

/** Merkt sich, bis wann das Abo nicht versucht wird. Lebt im Prozess; nach einem Neustart wird neu versucht. */
export class AboPause {
  private bisMs = 0;
  private stufe = 0;

  /**
   * Limit gemeldet. Laeuft schon eine Pause, bleibt sie, wie sie ist: Mehrere Aufrufe, die
   * gleichzeitig am selben Limit scheitern, sollen die Stufe nicht hochtreiben.
   */
  melden(limit: AboLimit, jetzt: number = Date.now()): number {
    if (this.aktiv(jetzt)) return this.bisMs;
    let ms: number;
    if (limit.retryAfterS && limit.retryAfterS > 0) {
      ms = limit.retryAfterS * 1000;
    } else if (!limit.kontingent) {
      ms = ABO_PAUSE_TAKT_MIN * 60_000;
    } else {
      ms = ABO_PAUSE_STUFEN_MIN[Math.min(this.stufe, ABO_PAUSE_STUFEN_MIN.length - 1)]! * 60_000;
      this.stufe++;
    }
    this.bisMs = jetzt + Math.min(PAUSE_HOECHSTENS_MS, Math.max(PAUSE_MINDESTENS_MS, ms));
    return this.bisMs;
  }

  aktiv(jetzt: number = Date.now()): boolean {
    return jetzt < this.bisMs;
  }

  /** Ende der laufenden Pause (ms seit 1970) oder null. */
  bis(jetzt: number = Date.now()): number | null {
    return this.aktiv(jetzt) ? this.bisMs : null;
  }

  /** Ein Aufruf ueber das Abo lief durch: Pause und Stufe zurueck. true, wenn sich etwas geaendert hat. */
  erfolg(): boolean {
    const war = this.bisMs !== 0 || this.stufe !== 0;
    this.bisMs = 0;
    this.stufe = 0;
    return war;
  }
}

/**
 * Ueber welchen Zugang laeuft der naechste OpenAI-Aufruf?
 *   - Abo verbunden und nicht pausiert → Abo.
 *   - Abo pausiert und ein anderer Zugang vorhanden → dieser (Rueckfall).
 *   - Abo pausiert ohne anderen Zugang → weiter das Abo; der Aufruf zeigt dann die Meldung von OpenAI.
 *   - Kein nutzbares Abo → wie bisher: unter Sperre oder ohne Freigabe der Organisation der
 *     Schluessel, sonst der gespeicherte Modus.
 */
export function openaiZugangsart(a: {
  aboVerbunden: boolean;
  pausiert: boolean;
  rueckfall: boolean;
  gesperrt: boolean;
  planErlaubt: boolean;
  gespeichert: "api-key" | "subscription";
}): "api-key" | "subscription" {
  if (a.aboVerbunden) return a.pausiert && a.rueckfall ? "api-key" : "subscription";
  if (a.gesperrt || !a.planErlaubt) return "api-key";
  return a.gespeichert;
}

/** Terminaler Rahmen eines Versuchs; `aboLimit` ist nur intern und verlaesst den Anbieter nicht. */
export interface RueckfallRahmen {
  done: boolean;
  aboLimit?: AboLimit;
}

/**
 * Einen Aufruf mit Rueckfall fahren. `versuch` startet einen Durchlauf mit dem Zugang, der in
 * diesem Moment gilt. Endet der erste mit dem Abo-Limit, wird es gemeldet (`limitMelden` setzt
 * die Pause und sagt, ob es einen anderen Zugang gibt). Hat der Aufruf bis dahin noch nichts
 * geliefert, laeuft er sofort ein zweites Mal, jetzt ueber den anderen Zugang. Sonst endet er
 * mit dem Fehler; erst der naechste Aufruf nimmt den anderen Zugang. Der Rueckfall selbst wird
 * nicht noch einmal umgeleitet.
 */
export async function* mitAboRueckfall<F extends RueckfallRahmen>(
  versuch: () => AsyncGenerator<F, void, void>,
  limitMelden: (limit: AboLimit) => boolean,
): AsyncGenerator<Omit<F, "aboLimit">, void, void> {
  let geliefert = false;
  for await (const rahmen of versuch()) {
    const { aboLimit, ...rest } = rahmen;
    if (rahmen.done && aboLimit) {
      const rueckfall = limitMelden(aboLimit);
      if (rueckfall && !geliefert) {
        for await (const zweiter of versuch()) {
          const { aboLimit: _nichtNochmal, ...r } = zweiter;
          yield r;
        }
        return;
      }
    }
    if (!rahmen.done) geliefert = true;
    yield rest;
  }
}

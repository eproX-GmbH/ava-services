// Taktgeber: hoechstens N Abfragen je Stunde, gleichmaessig verteilt mit etwas
// Streuung, damit die Abfragen nicht im Sekundentakt kommen. Zaehlt ueber ein
// gleitendes Fenster. Eine Abfrage ohne Antwort zaehlt nicht mit (`zurueck`),
// der Abstand zur naechsten bleibt aber: Ein Portal, das gerade nicht
// antwortet, wird nicht schneller gefragt als eines, das antwortet.

import { PFLEGE_JE_STUNDE, PORTAL_JE_STUNDE, PORTAL_STUNDE_MS, type PortalBuch } from "./portal-buch";

export class Taktgeber {
  private readonly zeiten: number[] = [];
  private letzterVersuch: number | undefined;
  private readonly mindestAbstandMs: number;

  constructor(
    private readonly jeStunde = 60,
    private readonly jetzt: () => number = Date.now,
    private readonly schlafen: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.mindestAbstandMs = Math.ceil(3_600_000 / Math.max(1, jeStunde));
  }

  /** Anzahl Abfragen in der letzten Stunde. */
  verbraucht(): number {
    const grenze = this.jetzt() - 3_600_000;
    while (this.zeiten.length && this.zeiten[0] < grenze) this.zeiten.shift();
    return this.zeiten.length;
  }

  frei(): number {
    return Math.max(0, this.jeStunde - this.verbraucht());
  }

  /** Die zuletzt gebuchte Abfrage blieb ohne Antwort und zaehlt nicht. */
  zurueck(): void {
    this.zeiten.pop();
  }

  /** Wartet, bis die naechste Abfrage erlaubt ist, und bucht sie. */
  async warten(): Promise<void> {
    for (;;) {
      const n = this.verbraucht();
      const letzte = this.letzterVersuch;
      const now = this.jetzt();
      if (n >= this.jeStunde) {
        await this.schlafen(Math.max(1000, this.zeiten[0] + 3_600_000 - now + 500));
        continue;
      }
      const seitLetzter = letzte === undefined ? Infinity : now - letzte;
      if (seitLetzter < this.mindestAbstandMs) {
        await this.schlafen(this.mindestAbstandMs - seitLetzter + Math.floor(Math.random() * 800));
        continue;
      }
      this.letzterVersuch = this.jetzt();
      this.zeiten.push(this.letzterVersuch);
      return;
    }
  }
}

/** Zwei Waechter fuer das Warten: Importe brauchen das Portal, oder der Worker soll enden. */
export type GemeinsamerTaktOptionen = {
  /** Obergrenze fuer die Pflege, gemessen an ALLEN Abfragen dieses Rechners in der letzten Stunde. */
  jeStunde?: number;
  /** Der Worker soll enden (App schliesst): jedes Warten hoert auf. */
  beenden?: () => boolean;
  jetzt?: () => number;
  schlafen?: (ms: number) => Promise<void>;
};

/** Abstand zweier Abfragen der Pflege: eine je Minute, unabhaengig von der Obergrenze des Rechners. */
const PFLEGE_ABSTAND_MS = 60_000;
/** Laenger wartet ein angefangenes Blatt nicht; der Auftrag muss in die Lease (20 Min.) passen. */
const ZU_ENDE_HOECHSTENS_MS = 5 * 60_000;
/** So lange darf das Buch das Eintragen verweigern, bevor der Auftrag scheitert. */
const EINTRAGEN_HOECHSTENS_MS = 2 * 60_000;
/** So oft schaut das Warten nach, ob inzwischen ein Import laeuft. */
const BLICK_MS = 2_000;

/**
 * Takt der Stammdatenpflege, wenn auf demselben Rechner Importe laufen koennen (PM-2026-0101).
 * Er zaehlt ueber das gemeinsame Abfragebuch: Die Pflege fragt nur, solange alle
 * zusammen unter `jeStunde` liegen, und tritt zurueck, sobald Importe das Portal brauchen.
 *
 * `warten()` liefert false, wenn sie zuruecktreten soll; dann wird NICHT abgefragt.
 */
export class GemeinsamerTakt {
  private readonly jeStunde: number;
  private readonly beenden: () => boolean;
  private readonly jetzt: () => number;
  private readonly schlafen: (ms: number) => Promise<void>;
  private letzterVersuch = -Infinity;

  constructor(
    private readonly buch: PortalBuch,
    o: GemeinsamerTaktOptionen = {},
  ) {
    this.jeStunde = Math.max(1, Math.min(o.jeStunde ?? PFLEGE_JE_STUNDE, PFLEGE_JE_STUNDE));
    this.beenden = o.beenden ?? (() => false);
    this.jetzt = o.jetzt ?? Date.now;
    this.schlafen = o.schlafen ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Buch lesbar und beschreibbar? Sonst nimmt der Worker seinen eigenen Takt. */
  nutzbar(): boolean {
    return this.buch.nutzbar();
  }

  /** Brauchen Importe das Portal gerade? */
  importAktiv(): boolean {
    return this.buch.anspruch() !== null;
  }

  /** Eigene Abfragen der Pflege in der letzten Stunde. */
  verbraucht(): number {
    return (this.buch.eintraege() ?? []).filter((e) => e.zweck === "pflege").length;
  }

  /** Was die Pflege jetzt noch darf, gemessen an allen Abfragen des Rechners. */
  frei(): number {
    const e = this.buch.eintraege();
    return e === null ? 0 : Math.max(0, this.jeStunde - e.length);
  }

  /** Wie lange dauern `anzahl` Abfragen im Takt, wenn nichts dazwischenkommt? */
  dauerFuer(anzahl: number): number {
    const e = this.buch.eintraege();
    if (e === null) return Infinity;
    const start = this.jetzt();
    const zeiten = e.map((x) => x.at);
    let letzte = this.letztePflege(e);
    let t = start;
    for (let i = 0; i < anzahl; i++) {
      t = Math.max(t, letzte + PFLEGE_ABSTAND_MS);
      const fenster = zeiten.filter((z) => z > t - PORTAL_STUNDE_MS);
      if (fenster.length >= this.jeStunde) t = fenster[fenster.length - this.jeStunde] + PORTAL_STUNDE_MS;
      zeiten.push(t);
      letzte = t;
    }
    return t - start;
  }

  /**
   * Wartet auf die naechste erlaubte Abfrage und bucht sie. false: zuruecktreten, nicht abfragen.
   * `zuEnde`: Ein angefangenes Blatt darf fertig werden. Dann zaehlt nur noch die Grenze des
   * Rechners, und der Import wartet die eine Abfrage ab.
   */
  async warten(o: { zuEnde?: boolean } = {}): Promise<boolean> {
    const beginn = this.jetzt();
    const grenze = o.zuEnde ? PORTAL_JE_STUNDE : this.jeStunde;
    let verweigertSeit: number | null = null;
    for (;;) {
      if (this.beenden()) return false;
      if (!o.zuEnde && this.importAktiv()) return false;
      const e = this.buch.eintraege();
      const now = this.jetzt();
      if (o.zuEnde && now - beginn > ZU_ENDE_HOECHSTENS_MS) return false;
      let rest = 1_000;
      let frei = e === null;
      if (e !== null) {
        rest = this.letztePflege(e) + PFLEGE_ABSTAND_MS - now;
        if (e.length >= grenze) rest = Math.max(rest, e[e.length - grenze].at + PORTAL_STUNDE_MS - now);
        if (rest <= 0) {
          if (this.buch.reserviere("pflege", grenze)) {
            this.letzterVersuch = this.jetzt();
            return true;
          }
          rest = 250; // Sperre belegt oder Platz gerade vergeben
          frei = true;
        }
      }
      verweigertSeit = frei ? (verweigertSeit ?? now) : null;
      if (verweigertSeit !== null && now - verweigertSeit > EINTRAGEN_HOECHSTENS_MS) throw new Error("Abfragebuch nicht beschreibbar");
      await this.schlafen(Math.min(BLICK_MS, Math.max(50, rest)));
    }
  }

  /** Die zuletzt gebuchte Abfrage blieb ohne Antwort und zaehlt nicht. */
  zurueck(): void {
    this.buch.storniere("pflege");
  }

  /** Letzte Abfrage der Pflege, auch eine ohne Antwort. */
  private letztePflege(e: Array<{ at: number; zweck: string }>): number {
    let letzte = this.letzterVersuch;
    for (const x of e) if (x.zweck === "pflege" && x.at > letzte) letzte = x.at;
    return letzte;
  }
}

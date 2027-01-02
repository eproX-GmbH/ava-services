// Gemeinsames Abfragebuch fuer handelsregister.de (PM-2026-0101, 2026-12-29).
//
// AVA fragt das Registerportal je Rechner hoechstens PORTAL_JE_STUNDE Mal je Stunde ab. Auf einem
// Rechner fragen drei Prozesse dort an: der Producer der Registerstufe (Importe und
// Gesellschafterlisten), die Stammdatenpflege und die Live-Suche. Bisher zaehlte jeder fuer sich.
// Dieses Buch zaehlt sie zusammen: eine kleine Datei je Rechner, eine Zeile je Abfrage
// ("<Millisekunden> <Zweck>"), dazu der Anspruch der Importe (anspruch.json), auf den die Pflege
// hoert. Es stehen nur Zeitpunkte und Zwecke darin, nie Firmen.
//
// Gezaehlt wird nur, worauf das Portal geantwortet hat (Joyce 2027-01-02). Eingetragen wird trotzdem
// vor der Abfrage, damit zwei Prozesse nicht denselben Platz nehmen; bleibt die Antwort aus (Fehler
// des Portals, Zeitueberschreitung), nimmt `storniere` den Eintrag wieder heraus.
//
// Geschrieben wird unter einer Sperrdatei und immer als ganze Datei per Umbenennen, damit Leser nie
// eine halbe Datei sehen. Nichts hier wirft: Ist der Ordner nicht beschreibbar, melden die Methoden
// das zurueck, und der Aufrufer zaehlt fuer sich weiter.
//
// ZWILLINGE: Diese Datei liegt zeichengleich in
//   packages/register-delta/src/portal-buch.ts
//   structured-content/src/infrastructure/utils/portal-buch.ts
//   services/desktop/src/main/register-delta/portal-buch.ts
// Aenderungen immer an allen dreien; services/desktop/scripts/test-portal-buch.mts prueft das.

import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type PortalZweck = "register" | "liste" | "suche" | "pflege";
export const PORTAL_ZWECKE: readonly PortalZweck[] = ["register", "liste", "suche", "pflege"];

/**
 * Obergrenze, die AVA sich je Stunde und Rechner setzt. Seit 2027-01-02 120 (Entscheidung Joyce),
 * vorher 60. Die Nutzungsordnung des Portals nennt 60 Abrufe je Stunde: Texte duerfen deshalb nicht
 * sagen, das Portal erlaube 120.
 */
export const PORTAL_JE_STUNDE = 120;
/**
 * Soviel davon nimmt die Stammdatenpflege hoechstens. Der Rest bleibt frei, damit ein Import sofort
 * anfangen kann (eine Firma mit Gesellschafterliste braucht acht bis neun Abfragen). 45 sind drei
 * Auftraege der Pflege zu 15, danach macht sie den Rest der Stunde Pause.
 */
export const PFLEGE_JE_STUNDE = 45;
export const PORTAL_STUNDE_MS = 3_600_000;
/** So lange gilt der Anspruch der Importe ohne Erneuerung (Absturz, Luecke zwischen zwei Firmen). */
export const ANSPRUCH_GUELTIG_MS = 120_000;

/** Eine Sperrdatei, die aelter ist, stammt von einem beendeten Prozess. */
const SPERRE_VERFALL_MS = 5_000;
const SPERRE_WARTEN_MS = 1_000;
/** Zeitpunkte aus der Zukunft (Uhr zurueckgestellt) zaehlen nicht; kleine Abweichungen schon. */
const ZUKUNFT_TOLERANZ_MS = 60_000;

export interface PortalEintrag {
  at: number;
  zweck: PortalZweck;
}

export interface PortalAnspruch {
  at: number;
  /** Laufende oder angestellte Portal-Laeufe der Importe. */
  laeufe: number;
  /** Gesellschafterlisten, die auf freie Abfragen warten. */
  listen: number;
}

function schlafeSynchron(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fehlerCode(err: unknown): string {
  return String((err as { code?: unknown } | null)?.code ?? "");
}

export class PortalBuch {
  private readonly datei: string;
  private readonly sperre: string;
  private readonly anspruchDatei: string;

  constructor(
    ordner: string,
    private readonly jetzt: () => number = Date.now,
  ) {
    this.datei = join(ordner, "abfragen.log");
    this.sperre = join(ordner, "abfragen.sperre");
    this.anspruchDatei = join(ordner, "anspruch.json");
    try {
      mkdirSync(ordner, { recursive: true });
    } catch {
      /* unten melden Lesen und Schreiben den Fehler */
    }
  }

  /** Abfragen der letzten Stunde, aelteste zuerst; null, wenn das Buch nicht lesbar ist. */
  eintraege(): PortalEintrag[] | null {
    let text: string;
    try {
      text = readFileSync(this.datei, "utf8");
    } catch (err) {
      return fehlerCode(err) === "ENOENT" ? [] : null;
    }
    const now = this.jetzt();
    const out: PortalEintrag[] = [];
    for (const zeile of text.split("\n")) {
      const m = /^(\d{1,16}) ([a-z]+)$/.exec(zeile.trim());
      if (!m) continue;
      const at = Number(m[1]);
      const zweck = m[2] as PortalZweck;
      if (!PORTAL_ZWECKE.includes(zweck) || at <= now - PORTAL_STUNDE_MS || at > now + ZUKUNFT_TOLERANZ_MS) continue;
      out.push({ at, zweck });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  /** Laesst sich das Buch lesen und schreiben? Sonst zaehlt der Aufrufer fuer sich. */
  nutzbar(): boolean {
    if (!this.sperren()) return false;
    try {
      const alt = this.eintraege();
      return alt !== null && this.schreibe(alt);
    } finally {
      this.freigeben();
    }
  }

  /** Abfragen eintragen, ohne zu bremsen. false, wenn sie nicht ins Buch gekommen sind. */
  buche(zweck: PortalZweck, anzahl = 1): boolean {
    const neu = this.zeilen(zweck, anzahl);
    const gesperrt = this.sperren();
    try {
      if (gesperrt) {
        const alt = this.eintraege();
        if (alt !== null && this.schreibe([...alt, ...neu])) return true;
      }
      // Ohne Sperre anhaengen: lieber ungenau gezaehlt als gar nicht.
      appendFileSync(this.datei, neu.map((e) => `${e.at} ${e.zweck}\n`).join(""), "utf8");
      return true;
    } catch {
      return false;
    } finally {
      if (gesperrt) this.freigeben();
    }
  }

  /**
   * Eintragen, aber nur, wenn danach hoechstens `grenze` Abfragen in der letzten Stunde stehen.
   * Pruefen und Eintragen sind ein Schritt, damit zwei Prozesse nicht denselben Platz nehmen.
   */
  reserviere(zweck: PortalZweck, grenze: number, anzahl = 1): boolean {
    if (!this.sperren()) return false;
    try {
      const alt = this.eintraege();
      if (alt === null || alt.length + anzahl > grenze) return false;
      return this.schreibe([...alt, ...this.zeilen(zweck, anzahl)]);
    } finally {
      this.freigeben();
    }
  }

  /**
   * Die Abfrage blieb ohne Antwort und zaehlt nicht: Eintrag dieses Zwecks entfernen, der `at` am
   * naechsten liegt. false, wenn keiner mehr da ist oder das Buch sich nicht schreiben laesst.
   */
  storniere(zweck: PortalZweck, at: number = this.jetzt()): boolean {
    if (!this.sperren()) return false;
    try {
      const alt = this.eintraege();
      let weg = -1;
      (alt ?? []).forEach((e, i) => {
        if (e.zweck === zweck && (weg === -1 || Math.abs(e.at - at) <= Math.abs(alt![weg]!.at - at))) weg = i;
      });
      return weg !== -1 && this.schreibe(alt!.filter((_, i) => i !== weg));
    } finally {
      this.freigeben();
    }
  }

  /** Importe brauchen das Portal: die Pflege wartet, bis der Anspruch verfaellt. */
  anspruchSetzen(a: { laeufe: number; listen: number }): void {
    try {
      this.ersetze(this.anspruchDatei, JSON.stringify({ at: this.jetzt(), laeufe: a.laeufe, listen: a.listen }));
    } catch {
      /* dann laeuft die Pflege weiter; die gemeinsame Grenze gilt trotzdem */
    }
  }

  /** Gueltiger Anspruch der Importe, sonst null. */
  anspruch(): PortalAnspruch | null {
    try {
      const roh = JSON.parse(readFileSync(this.anspruchDatei, "utf8")) as Partial<PortalAnspruch> | null;
      const at = Number(roh?.at);
      const now = this.jetzt();
      if (!Number.isFinite(at) || at <= now - ANSPRUCH_GUELTIG_MS || at > now + ZUKUNFT_TOLERANZ_MS) return null;
      const zahl = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : 0);
      return { at, laeufe: zahl(roh?.laeufe), listen: zahl(roh?.listen) };
    } catch {
      return null;
    }
  }

  private zeilen(zweck: PortalZweck, anzahl: number): PortalEintrag[] {
    const at = Math.trunc(this.jetzt());
    return Array.from({ length: Math.max(0, anzahl) }, () => ({ at, zweck }));
  }

  private schreibe(eintraege: PortalEintrag[]): boolean {
    try {
      this.ersetze(this.datei, eintraege.map((e) => `${e.at} ${e.zweck}\n`).join(""));
      return true;
    } catch {
      return false;
    }
  }

  /** Datei als Ganzes ersetzen. Windows lehnt das Umbenennen ab, solange jemand liest: kurz wiederholen. */
  private ersetze(ziel: string, inhalt: string): void {
    const neben = `${ziel}.${process.pid}.neu`;
    writeFileSync(neben, inhalt, "utf8");
    for (let versuch = 0; ; versuch++) {
      try {
        renameSync(neben, ziel);
        return;
      } catch (err) {
        if (versuch >= 5) {
          rmSync(neben, { force: true });
          throw err;
        }
        schlafeSynchron(20);
      }
    }
  }

  private sperren(): boolean {
    const bis = Date.now() + SPERRE_WARTEN_MS;
    for (;;) {
      try {
        closeSync(openSync(this.sperre, "wx"));
        return true;
      } catch (err) {
        // EPERM/EACCES/EBUSY: Windows, waehrend der andere Prozess die Sperre gerade loescht.
        if (!["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(fehlerCode(err))) return false;
      }
      try {
        if (Date.now() - statSync(this.sperre).mtimeMs > SPERRE_VERFALL_MS) {
          rmSync(this.sperre, { force: true });
          continue;
        }
      } catch {
        /* gerade freigegeben */
      }
      if (Date.now() >= bis) return false;
      schlafeSynchron(10);
    }
  }

  private freigeben(): void {
    try {
      rmSync(this.sperre, { force: true });
    } catch {
      /* verfaellt nach SPERRE_VERFALL_MS */
    }
  }
}

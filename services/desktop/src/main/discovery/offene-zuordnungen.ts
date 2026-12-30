// Radar-Treffer, die sich keiner Firma zuordnen liessen, mit Grund.
//
// Sie bleiben im Radar offen, bis der Nutzer entscheidet, werden von „die besten N“ aber nicht noch
// einmal gewaehlt: Mit ihrem hohen Score besetzten sie sonst bei jedem Lauf wieder die ersten
// Plaetze. Seit 2026-12-30 liest auch die Rangliste mit: Der Radar zaehlte sie weiter als
// „passend“, meldete „Ziel erreicht“ und suchte nicht mehr, waehrend jede Uebernahme leer
// ausging (Befund Patrick, PM-2026-0114/0115).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { paths } from "../../core/platform";

/** Neue Registereintraege koennen einen Treffer spaeter doch noch zuordenbar machen. */
const NEU_PRUEFEN_NACH_MS = 30 * 24 * 3600_000;
/**
 * Stand der Zuordnungsregeln. Hochzaehlen, wenn das Gateway Firmen findet, die es vorher nicht fand:
 * Vermerke eines aelteren Stands gelten dann nicht mehr, und die Treffer kommen sofort wieder dran.
 * 2 = Auswahl nur bei wirklich gleichem Namen, Name laut Impressum zaehlt mit (2026-12-30).
 */
const ZUORDNUNG_STAND = 2;

/** `grund`: nicht zuordenbar. `form`: nur nach der Rechtsform geprueft (null = nicht erkennbar), sonst waehlbar. */
export type Vermerk = { grund?: string; form?: string | null; am: string; stand?: number };

export class OffeneZuordnungen {
  private readonly datei: string;

  constructor(dir?: string) {
    this.datei = join(dir ?? join(paths().get("userData"), "discovery"), "offene-zuordnungen.json");
  }

  lesen(jetzt = Date.now()): Map<string, Vermerk> {
    try {
      const roh: unknown = JSON.parse(readFileSync(this.datei, "utf8"));
      if (!roh || typeof roh !== "object" || Array.isArray(roh)) return new Map();
      return new Map(
        Object.entries(roh as Record<string, Vermerk>).filter(
          ([, v]) => (typeof v?.grund === "string" || v?.form !== undefined) && v.stand === ZUORDNUNG_STAND && jetzt - Date.parse(v.am) < NEU_PRUEFEN_NACH_MS,
        ),
      );
    } catch {
      return new Map();
    }
  }

  merken(neu: Map<string, Omit<Vermerk, "am" | "stand">>, jetzt = Date.now()): void {
    if (neu.size === 0) return;
    const alle = this.lesen(jetzt);
    for (const [id, v] of neu) alle.set(id, { ...v, am: new Date(jetzt).toISOString(), stand: ZUORDNUNG_STAND });
    try {
      mkdirSync(dirname(this.datei), { recursive: true });
      writeFileSync(this.datei, JSON.stringify(Object.fromEntries(alle)), "utf8");
    } catch (err) {
      console.warn("[radar] offene Zuordnungen nicht gespeichert:", err);
    }
  }
}

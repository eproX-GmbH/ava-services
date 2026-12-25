// Wo der Radar im Register zuletzt aufgehoert hat, je Suchgebiet (B28, 2026-12-25).
//
// Der Register-Kanal liefert je Suche nur eine Handvoll Firmen (jede braucht eine Google-Abfrage nach
// der Website). Ohne gemerkte Position kamen jedes Mal dieselben ersten: Firmen ohne auffindbare
// Website werden nie Radar-Treffer, blieben also fuer immer vorn stehen und blockierten den Rest.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { paths } from "../../core/platform";

/** Ist ein Umkreis ganz durchgesehen, faengt er nach dieser Zeit von vorn an (neue Eintragungen). */
const NEU_NACH_MS = 30 * 24 * 3600_000;

type Eintrag = { nach: string | null; am: string };

export class RegisterStand {
  private readonly datei: string;

  constructor(dir?: string) {
    this.datei = join(dir ?? join(paths().get("userData"), "discovery"), "register-stand.json");
  }

  private laden(): Record<string, Eintrag> {
    try {
      const roh: unknown = JSON.parse(readFileSync(this.datei, "utf8"));
      return roh && typeof roh === "object" && !Array.isArray(roh) ? (roh as Record<string, Eintrag>) : {};
    } catch {
      return {};
    }
  }

  /** Leseposition; "" = von vorn, null = dieser Umkreis ist vorerst durch. */
  lesen(gebiet: string, jetzt = Date.now()): string | null {
    const e = this.laden()[gebiet];
    if (!e) return "";
    if (typeof e.nach === "string") return e.nach;
    return jetzt - Date.parse(e.am) < NEU_NACH_MS ? null : "";
  }

  merken(gebiet: string, nach: string | null, jetzt = Date.now()): void {
    try {
      mkdirSync(dirname(this.datei), { recursive: true });
      writeFileSync(this.datei, JSON.stringify({ ...this.laden(), [gebiet]: { nach, am: new Date(jetzt).toISOString() } }), "utf8");
    } catch (err) {
      console.warn("[radar] Leseposition im Register nicht gespeichert:", err);
    }
  }
}

// Sammelaktion im Radar: viele Firmen auf einmal importieren oder ignorieren, ausgewaehlt nach Score,
// Rechtsform und ob sie schon bekannt sind (PM-2026-0079, 2026-12-28). Eine einmalige Aktion mit
// Vorschau; dauerhafte Regeln gibt es bewusst nicht. Radar-Seite und Chat nutzen dieselbe Auswahl.

import type { RechtsformStand } from "./radar-ziel";

export interface AuswahlRegel {
  /** Beide Grenzen einschliesslich, 0 bis 100; leer = offen. Scores sind ganze Zahlen: „ueber 79“ ist „ab 80“. */
  scoreVon?: number | null;
  scoreBis?: number | null;
  /** Leer = jede, auch wenn sie nicht feststeht. */
  rechtsformen?: readonly string[];
  /** „bekannt“ = steht schon in „Meine Firmen“. */
  status?: "alle" | "neu" | "bekannt";
}

/** Was Vorschau und Ausfuehrung von einer Firma brauchen. */
export interface AuswahlZeile {
  discoveryId: string;
  name: string;
  land?: string;
  ort: string | null;
  plz: string | null;
  website: string;
  matchScore: number | null;
  rechtsform: string | null;
  rechtsformStand: RechtsformStand;
  bereitsInAva: boolean;
}

/** So viele Firmen importiert eine Sammelaktion hoechstens (ein Vorgang, Grenze des Gateways 500). Ignorieren geht ohne Grenze. */
export const SAMMEL_IMPORT_MAX = 300;

/** Ist ueberhaupt etwas eingegrenzt? Ohne Eingrenzung waeren es alle bewerteten Firmen. */
export function hatEingrenzung(r: AuswahlRegel): boolean {
  return r.scoreVon != null || r.scoreBis != null || (r.rechtsformen?.length ?? 0) > 0 || (r.status ?? "alle") !== "alle";
}

/** Zutreffende Firmen, beste zuerst. Firmen ohne Score sind nie dabei: Ueber sie weiss AVA noch nichts. */
export function auswahlTreffer<T extends AuswahlZeile>(zeilen: readonly T[], r: AuswahlRegel): T[] {
  return zeilen
    .filter(
      (z) =>
        z.matchScore !== null &&
        (r.scoreVon == null || z.matchScore >= r.scoreVon) &&
        (r.scoreBis == null || z.matchScore <= r.scoreBis) &&
        (!r.rechtsformen?.length || (z.rechtsform !== null && r.rechtsformen.includes(z.rechtsform))) &&
        (r.status === "neu" ? !z.bereitsInAva : r.status === "bekannt" ? z.bereitsInAva : true),
    )
    .sort((a, b) => b.matchScore! - a.matchScore! || a.name.localeCompare(b.name, "de"));
}

/** Die Auswahl in Worten, fuer die Rueckfrage im Chat. */
export function auswahlText(r: AuswahlRegel): string {
  const score =
    r.scoreVon != null && r.scoreBis != null ? `Score ${r.scoreVon} bis ${r.scoreBis}` : r.scoreVon != null ? `Score ab ${r.scoreVon}` : r.scoreBis != null ? `Score bis ${r.scoreBis}` : "";
  return [
    score,
    r.rechtsformen?.length ? `Rechtsform ${r.rechtsformen.join(", ")}` : "",
    r.status === "neu" ? "noch nicht in „Meine Firmen“" : r.status === "bekannt" ? "schon in „Meine Firmen“" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

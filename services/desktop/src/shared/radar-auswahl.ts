// Sammelaktion im Radar: viele Firmen auf einmal importieren oder ignorieren, ausgewaehlt nach Score,
// Rechtsform und ob sie schon bekannt sind (PM-2026-0079, 2026-12-28), oder nach dem Grund, warum es
// keinen Score gibt (PM-2026-0103). Eine einmalige Aktion mit Vorschau; dauerhafte Regeln gibt es
// bewusst nicht. Radar-Seite und Chat nutzen dieselbe Auswahl.

import type { OhnePunkte, RechtsformStand } from "./radar-ziel";

/** Gruende, aus denen es keinen Score gibt und von selbst auch keiner kommt; in Worten fuer Dialog und Chat. */
export const OHNE_SCORE_TEXT = {
  website_nicht_erreichbar: "Website nicht erreichbar",
  website_zu_wenig_text: "Zu wenig Text auf der Website",
  website_untersagt: "Website erlaubt kein automatisches Lesen",
  keine_firmenwebsite: "Keine eigene Firmen-Website",
  website_nicht_lesbar: "Website aus anderem Grund nicht lesbar",
  ausserhalb: "Außerhalb deines Suchgebiets",
  andere_rechtsform: "Andere Rechtsform als im Idealkundenprofil",
  rechtsform_offen: "Rechtsform nicht feststellbar",
} as const;
export type OhneScoreGrund = keyof typeof OHNE_SCORE_TEXT;
export const OHNE_SCORE_GRUENDE = Object.keys(OHNE_SCORE_TEXT) as OhneScoreGrund[];

/** null = hat einen Score. „ausstehend“ = die Bewertung laeuft noch; solche Firmen sind nie auswaehlbar. */
export function ohneScoreGrund(z: { matchScore: number | null; ohnePunkte: OhnePunkte | null; ohnePunkteGrund: string | null }): OhneScoreGrund | "ausstehend" | null {
  if (z.matchScore !== null) return null;
  if (z.ohnePunkte === "ausserhalb" || z.ohnePunkte === "andere_rechtsform" || z.ohnePunkte === "rechtsform_offen") return z.ohnePunkte;
  if (z.ohnePunkte !== "nicht_lesbar") return "ausstehend";
  // Die Gruende schreibt der Lesedienst (discovery/profiler.ts, keine-firmenseite.ts).
  const g = z.ohnePunkteGrund ?? "";
  if (/nicht erreichbar/i.test(g)) return "website_nicht_erreichbar";
  if (/zu wenig Text/i.test(g)) return "website_zu_wenig_text";
  if (/untersagt/i.test(g)) return "website_untersagt";
  if (/statt (eigener )?Firmen-Website/i.test(g)) return "keine_firmenwebsite";
  return "website_nicht_lesbar";
}

export interface AuswahlRegel {
  /** Beide Grenzen einschliesslich, 0 bis 100; leer = offen. Scores sind ganze Zahlen: „ueber 79“ ist „ab 80“. */
  scoreVon?: number | null;
  scoreBis?: number | null;
  /** Leer = jede, auch wenn sie nicht feststeht. */
  rechtsformen?: readonly string[];
  /** „bekannt“ = steht schon in „Meine Firmen“. */
  status?: "alle" | "neu" | "bekannt";
  /**
   * Firmen ohne Score, aus diesen Gruenden. Unabhaengig von den Score-Grenzen: Mit Grenzen kommen sie
   * zu den bewerteten dazu, ohne Grenzen sind es nur sie. Rechtsform und Status gelten fuer alle.
   */
  ohneScore?: readonly OhneScoreGrund[];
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
  ohnePunkte: OhnePunkte | null;
  ohnePunkteGrund: string | null;
  rechtsform: string | null;
  rechtsformStand: RechtsformStand;
  bereitsInAva: boolean;
}

/** So viele Firmen importiert eine Sammelaktion hoechstens (ein Vorgang, Grenze des Gateways 500). Ignorieren geht ohne Grenze. */
export const SAMMEL_IMPORT_MAX = 300;

/** Ist ueberhaupt etwas eingegrenzt? Ohne Eingrenzung waeren es alle bewerteten Firmen. */
export function hatEingrenzung(r: AuswahlRegel): boolean {
  return r.scoreVon != null || r.scoreBis != null || (r.rechtsformen?.length ?? 0) > 0 || (r.ohneScore?.length ?? 0) > 0 || (r.status ?? "alle") !== "alle";
}

const passtZu = (z: AuswahlZeile, r: AuswahlRegel): boolean =>
  (!r.rechtsformen?.length || (z.rechtsform !== null && r.rechtsformen.includes(z.rechtsform))) &&
  (r.status === "neu" ? !z.bereitsInAva : r.status === "bekannt" ? z.bereitsInAva : true);

/** Zutreffende Firmen, beste zuerst. Ohne Score nur, wenn ihr Grund gewaehlt ist; noch ausstehende nie. */
export function auswahlTreffer<T extends AuswahlZeile>(zeilen: readonly T[], r: AuswahlRegel): T[] {
  const gruende: readonly string[] = r.ohneScore ?? [];
  const bewertete = gruende.length === 0 || r.scoreVon != null || r.scoreBis != null;
  return zeilen
    .filter((z) => {
      if (!passtZu(z, r)) return false;
      if (z.matchScore === null) return gruende.includes(ohneScoreGrund(z)!);
      return bewertete && (r.scoreVon == null || z.matchScore >= r.scoreVon) && (r.scoreBis == null || z.matchScore <= r.scoreBis);
    })
    .sort((a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1) || a.name.localeCompare(b.name, "de"));
}

/** Wie viele Firmen je Grund keinen Score haben; mit Regel nur die, die zu Rechtsform und Status passen. */
export function ohneScoreZahlen(zeilen: readonly AuswahlZeile[], r: AuswahlRegel = {}): { gruende: Partial<Record<OhneScoreGrund, number>>; ausstehend: number } {
  const gruende: Partial<Record<OhneScoreGrund, number>> = {};
  let ausstehend = 0;
  for (const z of zeilen) {
    const g = ohneScoreGrund(z);
    if (g === null || !passtZu(z, r)) continue;
    if (g === "ausstehend") ausstehend++;
    else gruende[g] = (gruende[g] ?? 0) + 1;
  }
  return { gruende, ausstehend };
}

/** Die Auswahl in Worten, fuer die Rueckfrage im Chat. */
export function auswahlText(r: AuswahlRegel): string {
  const score =
    r.scoreVon != null && r.scoreBis != null ? `Score ${r.scoreVon} bis ${r.scoreBis}` : r.scoreVon != null ? `Score ab ${r.scoreVon}` : r.scoreBis != null ? `Score bis ${r.scoreBis}` : "";
  const ohne = r.ohneScore?.length ? `ohne Score (${r.ohneScore.map((g) => OHNE_SCORE_TEXT[g]).join("; ")})` : "";
  return [
    [score, ohne].filter(Boolean).join(" und dazu "),
    r.rechtsformen?.length ? `Rechtsform ${r.rechtsformen.join(", ")}` : "",
    r.status === "neu" ? "noch nicht in „Meine Firmen“" : r.status === "bekannt" ? "schon in „Meine Firmen“" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

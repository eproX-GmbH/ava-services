// Heute-Liste: Eingaben von aussen pruefen (Fenster ueber IPC, PWA ueber den
// App-Kanal). Eine Stelle, damit beide Wege dieselben Arten, Gruende und
// Ergebnisse zulassen.

import type { HeuteAblehnGrund, HeuteAnsicht, HeuteErgebnis, HeuteRueckmeldung } from "../../shared/heute-types";

const GRUENDE: ReadonlySet<string> = new Set<HeuteAblehnGrund>(["person", "firma", "anlass", "kontakt"]);
const ERGEBNISSE: ReadonlySet<string> = new Set<HeuteErgebnis>(["erreicht", "nicht_erreicht", "termin"]);

export function rueckmeldungAusEingabe(v: unknown): HeuteRueckmeldung | null {
  const r = (v ?? {}) as Record<string, unknown>;
  if (r["art"] === "erledigt") {
    const ergebnis = typeof r["ergebnis"] === "string" && ERGEBNISSE.has(r["ergebnis"]) ? (r["ergebnis"] as HeuteErgebnis) : undefined;
    return { art: "erledigt", ...(ergebnis ? { ergebnis } : {}) };
  }
  if (r["art"] === "spaeter" && typeof r["bis"] === "string" && Number.isFinite(Date.parse(r["bis"]))) return { art: "spaeter", bis: r["bis"] };
  if (r["art"] === "passt_nicht") {
    const grund = typeof r["grund"] === "string" && GRUENDE.has(r["grund"]) ? (r["grund"] as HeuteAblehnGrund) : undefined;
    return { art: "passt_nicht", ...(grund ? { grund } : {}) };
  }
  return null;
}

/** „Alle Anrufe auf morgen“: der Tag und die Anrufe, die der Nutzer beim Bestaetigen vor sich hatte. */
export function anrufeSpaeterAusEingabe(v: unknown): { bis: string; ids: string[] } | null {
  const r = (v ?? {}) as Record<string, unknown>;
  if (typeof r["bis"] !== "string" || !Number.isFinite(Date.parse(r["bis"])) || !Array.isArray(r["ids"])) return null;
  const ids = [...new Set(r["ids"].filter((x): x is string => typeof x === "string" && x !== ""))];
  return ids.length > 0 ? { bis: r["bis"], ids } : null;
}

/** Liste oder Karten; alles andere null (dann aendert sich nichts). */
export const ansichtAusEingabe = (v: unknown): HeuteAnsicht | null => (v === "liste" || v === "karten" ? v : null);

/** "07:30" → Minuten seit Mitternacht; alles andere null. */
export function uhrzeitMinuten(v: unknown): number | null {
  const m = typeof v === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v.trim()) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

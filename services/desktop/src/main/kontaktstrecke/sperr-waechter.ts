// Kontaktsperre vor jeder Ansprache (docs/PLAN_KONTAKTSTRECKE.md, Leitentscheidung 2):
// Nicht der Workflow-Entwurf, sondern das Werkzeug selbst fragt die Sperre ab und
// verweigert. Ein falsch gebauter Ablauf kann die Sperre so nicht umgehen.
//
// Der Waechter huellt ein Werkzeug ein: Vor dem Lauf zieht er aus den Argumenten
// Firma, Person und Adressen und fragt das Gateway. Gesperrtes wird nicht
// vorbereitet und nicht versendet; bei Sammel-Werkzeugen faellt nur der gesperrte
// Eintrag heraus.

import type { Tool, ToolContext } from "../agent/types";
import type { StreckenClient } from "./client";
import type { SperrPruefung } from "../../shared/kontaktstrecke-types";

export interface SperrZiel {
  companyId?: string;
  personId?: string;
  email?: string;
}

export interface WaechterRegel<TArgs = Record<string, unknown>> {
  kanal: string;
  /** Wen das Werkzeug mit diesen Argumenten anspricht. */
  ziele: (args: TArgs) => SperrZiel[];
  /** Sammel-Werkzeug: gesperrte Eintraege entfernen statt alles abzulehnen. Liefert die Argumente ohne die gesperrten Ziele. */
  ohne?: (args: TArgs, gesperrt: SperrZiel[]) => TArgs | null;
}

const MERKEN_MS = 60_000;

/** Kurzer Zwischenspeicher, damit ein Stapel nicht je Eintrag mehrfach fragt. Sperren wirken spaetestens nach einer Minute. */
// Eine Sperre kann im Chat oder in der Oberflaeche gesetzt werden; beide melden es hier,
// damit keine Abfrage bis zum Ablauf ihres Zwischenspeichers einen alten Stand liefert.
const sperrHoerer = new Set<() => void>();
export function sperrenGeaendertMelden(): void {
  for (const h of sperrHoerer) {
    try {
      h();
    } catch {
      /* ein Hoerer darf die anderen nicht aufhalten */
    }
  }
}

export class SperrAbfrage {
  private readonly merk = new Map<string, { bis: number; r: SperrPruefung }>();
  constructor(private readonly client: () => StreckenClient | null) {
    sperrHoerer.add(() => this.vergessen());
  }

  async pruefe(z: SperrZiel, kanal: string, signal?: AbortSignal): Promise<SperrPruefung | null> {
    const c = this.client();
    if (!c) return null;
    if (!z.companyId && !z.personId && !z.email) return null;
    const key = `${kanal}|${z.companyId ?? ""}|${z.personId ?? ""}|${(z.email ?? "").toLowerCase()}`;
    const alt = this.merk.get(key);
    if (alt && alt.bis > Date.now()) return alt.r;
    const r = await c.pruefe({ ...(z.companyId ? { companyId: z.companyId } : {}), ...(z.personId ? { personId: z.personId } : {}), ...(z.email ? { email: z.email } : {}), kanal }, signal);
    this.merk.set(key, { bis: Date.now() + MERKEN_MS, r });
    if (this.merk.size > 2000) for (const [k, v] of this.merk) if (v.bis < Date.now()) this.merk.delete(k);
    return r;
  }

  vergessen(): void {
    this.merk.clear();
  }
}

function sperrText(z: SperrZiel, p: SperrPruefung): string {
  const s = p.sperren[0];
  const wen = z.email ?? z.personId ?? z.companyId ?? "dieser Kontakt";
  const art = s ? ({ widerspruch: "Widerspruch", absage: "Absage", pause: "Pause", kunde: "ist Kunde", manuell: "von Hand gesetzt" } as Record<string, string>)[s.art] ?? s.art : "";
  return `Kontaktsperre für ${wen}${art ? ` (${art}${s?.bis ? ` bis ${s.bis}` : ""})` : ""}${s?.grund ? `: ${s.grund}` : ""}`;
}

/**
 * Huellt ein Werkzeug mit der Sperr-Pruefung ein. Ist das Gateway nicht erreichbar,
 * wird NICHT vorbereitet oder versendet (im Zweifel fuer die Sperre).
 */
export function mitSperrWaechter<TArgs, TResult>(tool: Tool<TArgs, TResult>, regel: WaechterRegel<TArgs>, abfrage: SperrAbfrage): Tool<TArgs, TResult> {
  return {
    ...tool,
    run: async (args: TArgs, ctx: ToolContext): Promise<TResult> => {
      const ziele = regel.ziele(args).filter((z) => z.companyId || z.personId || z.email);
      if (ziele.length === 0) return tool.run(args, ctx);
      const gesperrt: Array<{ ziel: SperrZiel; text: string }> = [];
      try {
        for (const z of ziele) {
          const p = await abfrage.pruefe(z, regel.kanal, ctx.signal);
          if (p?.gesperrt) gesperrt.push({ ziel: z, text: sperrText(z, p) });
        }
      } catch (err) {
        return {
          error: `Die Kontaktsperren ließen sich gerade nicht prüfen (${err instanceof Error ? err.message.split(" — ")[0] : String(err)}). Deshalb wurde nichts vorbereitet oder versendet. Bitte gleich noch einmal versuchen.`,
        } as unknown as TResult;
      }
      if (gesperrt.length === 0) return tool.run(args, ctx);
      const hinweis = gesperrt.map((g) => g.text);
      if (regel.ohne) {
        const rest = regel.ohne(args, gesperrt.map((g) => g.ziel));
        if (rest) {
          const r = await tool.run(rest, ctx);
          return (r && typeof r === "object" && !Array.isArray(r) ? { ...(r as Record<string, unknown>), gesperrtAusgelassen: hinweis } : r) as TResult;
        }
      }
      return {
        error: `${hinweis.join("; ")}. Für gesperrte Kontakte wird nichts vorbereitet oder versendet. Nicht erneut versuchen; die Sperre kann nur der Nutzer aufheben.`,
        gesperrt: true,
      } as unknown as TResult;
    },
  };
}

// Welche Arten von Betrieben auf der Karte passen zum Idealkundenprofil? (Echte Suche 2026-12-25)
//
// Der Kartenkanal liefert jedes Buero und jeden Handwerksbetrieb der Gegend: Versicherungen, Kanzleien,
// Maler, Fotografen. Um Herford waren das rund 60 % der Eintraege. Seit bekannte Firmen vor dem Deckel
// abgezogen werden (B28), fuellten sie je Suche bis zu 300 Plaetze, und jede kostete einen KI-Aufruf
// zum Lesen. Jetzt entscheidet das Modell einmal je Idealkundenprofil ueber die Arten (nicht ueber die
// Firmen); das Urteil bleibt gemerkt, gefragt wird nur nach Arten, die noch nicht dabei waren.
//
// Ohne Urteil (kein Modell, unbrauchbare Antwort) wird nichts aussortiert: lieber eine Firma zu viel.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as yup from "yup";
import { paths } from "../../core/platform";
import type { LlmProviderManager } from "../agent/providers";
import { buildMessages, parseJsonObject, streamToText } from "../link-monitor/llm";

/** Mehr Arten fragt eine Suche nicht ab; der Rest ist mit der naechsten dran und geht bis dahin durch. */
const JE_FRAGE = 150;

const antwortSchema = yup.object({ unpassend: yup.array().of(yup.string().required()).required() });

interface Datei {
  profil: string;
  passt: Record<string, boolean>;
}

export class KartenKategorien {
  private readonly datei: string;

  constructor(dir?: string) {
    this.datei = join(dir ?? join(paths().get("userData"), "discovery"), "karten-kategorien.json");
  }

  private laden(profil: string): Record<string, boolean> {
    try {
      const roh = JSON.parse(readFileSync(this.datei, "utf8")) as Partial<Datei>;
      return roh.profil === profil && roh.passt && typeof roh.passt === "object" ? roh.passt : {};
    } catch {
      return {};
    }
  }

  /** Arten, die sicher nicht passen. Eintraege ohne Art gehen immer durch und stehen nie in der Menge. */
  async unpassende(providers: LlmProviderManager | null, profil: { kennung: string; text: string }, arten: readonly string[], hinweise: string[]): Promise<Set<string>> {
    const passt = this.laden(profil.kennung);
    const neu = [...new Set(arten)].filter((a) => typeof passt[a] !== "boolean").sort().slice(0, JE_FRAGE);
    if (neu.length > 0 && providers?.getStatus().ready) {
      try {
        const weg = await fragen(providers, profil.text, neu);
        for (const a of neu) passt[a] = !weg.has(a);
        mkdirSync(dirname(this.datei), { recursive: true });
        writeFileSync(this.datei, JSON.stringify({ profil: profil.kennung, passt } satisfies Datei), "utf8");
      } catch (err) {
        hinweise.push(`Arten von Betrieben auf der Karte nicht geprueft (${err instanceof Error ? err.message : String(err)}), alle uebernommen.`);
      }
    }
    return new Set(Object.keys(passt).filter((a) => passt[a] === false));
  }
}

async function fragen(providers: LlmProviderManager, icpText: string, arten: string[]): Promise<Set<string>> {
  const system =
    "Du pruefst fuer eine B2B-Lead-Recherche, welche ARTEN von Betrieben als Zielkunden ausscheiden. " +
    "Du bekommst ein Idealkundenprofil (ICP) und eine Liste von Arten aus einer Landkarte. " +
    "Nenne nur Arten, bei denen praktisch kein Betrieb zum Profil passen kann. Im Zweifel nicht nennen: " +
    "Allgemeine Arten, unter denen sich passende Firmen verbergen koennen, bleiben drin.\n" +
    'Schreibweise genau wie in der Liste. Antworte NUR als JSON: {"unpassend": ["...", "..."]}';
  const override = providers.getProducerModelOverride();
  const raw = await streamToText(providers, buildMessages(system, `ICP:\n${icpText}\n\nArten:\n${arten.map((a) => `- ${a}`).join("\n")}`, "kartenarten"), {
    timeoutMs: 60_000,
    ...(override ? { modelOverride: override } : {}),
  });
  const { unpassend } = antwortSchema.validateSync(parseJsonObject(raw), { strict: true });
  const bekannt = new Set(arten);
  return new Set(unpassend.map((a) => a.trim()).filter((a) => bekannt.has(a)));
}

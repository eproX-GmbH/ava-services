// Genau N Firmen aus dem Radar uebernehmen (B30, 2026-12-25, PM-2026-0074/0075).
//
// Bisher waehlte ein Workflow fuenf TREFFER, gezaehlt werden aber FIRMEN, und dazwischen liegt die
// Zuordnung zum Handelsregister: Ein Treffer ohne eindeutige Registerfirma bleibt offen, zwei
// Treffer koennen dieselbe Firma sein, und manche steht schon in „Meine Firmen“. Aus fuenf wurden
// drei. Hier wird erst zugeordnet und dann gezaehlt; fuer jeden Ausfall rueckt der naechstbeste
// Treffer nach, bis die Zahl stimmt oder es keine passenden mehr gibt.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { paths } from "../../core/platform";
import type { GatewayClient } from "../agent/gateway-client";
import type { MatchStore } from "./match-store";
import { RADAR_PASSEND_AB, rechtsformStandText } from "../../shared/radar-ziel";
import { rechtsformenAbgleich, type Rechtsformvorgabe } from "../../shared/rechtsform";
import { entscheidungenSpeichern, firmaBestimmen, firmenImportieren, imRegisterSuchen, ZUORDNEN_BATCH, type CandidateLookupRow, type Zugeordnet } from "./decide";
import { freePlanAusschnitt, istVollzugriff, kandidatenRangliste, RANGLISTE_ABRUF_MAX, type CandidateListRow } from "./list";

/** So viele Firmen hoechstens auf einmal (wie bei einer Liste einzelner Entscheidungen). */
export const BESTE_MAX = 200;
/** So viele Treffer prueft ein Lauf hoechstens gegen das Register; je 50 dauern einige Sekunden. */
const PRUEFEN_MAX = 300;
/** Uebersprungene mit Grund, die im Ergebnis stehen; der Rest wird gezaehlt. */
const UEBERSPRUNGEN_MAX = 30;
/** Auch das Register half nicht weiter: sagen, wie weit die Pruefung ist, nicht pauschal „nicht erkennbar“. */
const formUnbekannt = (r: CandidateListRow): string => rechtsformStandText(r.rechtsformStand === "bekannt" ? "nicht_erkennbar" : r.rechtsformStand, r.rechtsformGrund);

/** Neue Registereintraege koennen einen Treffer spaeter doch noch zuordenbar machen. */
const NEU_PRUEFEN_NACH_MS = 30 * 24 * 3600_000;

/** `grund`: nicht zuordenbar. `form`: nur nach der Rechtsform geprueft (null = nicht erkennbar), sonst waehlbar. */
type Vermerk = { grund?: string; form?: string | null; am: string };

/**
 * Treffer, die sich nicht zuordnen liessen, mit Grund. Sie bleiben im Radar offen, bis der Nutzer
 * entscheidet, werden hier aber nicht noch einmal gewaehlt: Mit ihrem hohen Score besetzten sie
 * sonst bei jedem Lauf wieder die ersten Plaetze.
 */
export class OffeneZuordnungen {
  private readonly datei: string;

  constructor(dir?: string) {
    this.datei = join(dir ?? join(paths().get("userData"), "discovery"), "offene-zuordnungen.json");
  }

  lesen(jetzt = Date.now()): Map<string, Vermerk> {
    try {
      const roh: unknown = JSON.parse(readFileSync(this.datei, "utf8"));
      if (!roh || typeof roh !== "object" || Array.isArray(roh)) return new Map();
      return new Map(Object.entries(roh as Record<string, Vermerk>).filter(([, v]) => (typeof v?.grund === "string" || v?.form !== undefined) && jetzt - Date.parse(v.am) < NEU_PRUEFEN_NACH_MS));
    } catch {
      return new Map();
    }
  }

  merken(neu: Map<string, Omit<Vermerk, "am">>, jetzt = Date.now()): void {
    if (neu.size === 0) return;
    const alle = this.lesen(jetzt);
    for (const [id, v] of neu) alle.set(id, { ...v, am: new Date(jetzt).toISOString() });
    try {
      mkdirSync(dirname(this.datei), { recursive: true });
      writeFileSync(this.datei, JSON.stringify(Object.fromEntries(alle)), "utf8");
    } catch (err) {
      console.warn("[radar] offene Zuordnungen nicht gespeichert:", err);
    }
  }
}

export interface BesteWunsch {
  anzahl: number;
  /** Standard: ab wann der Radar einen Treffer passend nennt. */
  mindestScore?: number;
  /** Ohne Angabe gelten die Rechtsformen aus dem Idealkundenprofil. */
  rechtsformen?: readonly string[];
}

export interface BesteErgebnis {
  gewuenscht: number;
  /** Firmen, die dazugekommen sind. */
  importiert: number;
  transactionId: string | null;
  uebernommeneFirmen: Array<{ companyId: string; name: string; ort: string | null; score: number }>;
  /** Treffer, die in der Rangliste davor standen, aber keine neue Firma ergaben. */
  uebersprungen: Array<{ name: string; grund: string }>;
  weitereUebersprungen: number;
  /** true = es gab nicht genug passende Treffer. */
  vorratErschoepft: boolean;
  /** Aufgenommen, aber ruhend, weil das Kontingent voll ist. */
  ruhend: number;
  /** Ein Satz zum Ergebnis. */
  hinweis: string;
  /** Weiche Zuordnungen und Website-Anlagen, zum Pruefen fuer den Nutzer. */
  hinweise: string[];
}

export interface BesteDeps {
  gateway: GatewayClient;
  matchStore: MatchStore;
  /** Rechtsformen aus dem Idealkundenprofil (icp.rechtsformvorgabe()). */
  vorgabe: Rechtsformvorgabe;
  /** Plan des Nutzers: Im kostenlosen Plan stehen nur die sichtbaren Treffer zur Wahl. */
  tier: string | null;
  /** Ordner der Merkliste (Test). */
  dir?: string;
  signal?: AbortSignal;
}

const zeileFuerZuordnung = (r: CandidateListRow): CandidateLookupRow => ({ discoveryId: r.discoveryId, name: r.name, city: r.ort, plz: r.plz, domain: r.website, country: r.land });

/** Immer nur ein Lauf: Zwei Workflows zur selben Zeit naehmen sonst dieselben besten Treffer. */
let reihe: Promise<unknown> = Promise.resolve();

export function besteUebernehmen(deps: BesteDeps, wunsch: BesteWunsch): Promise<BesteErgebnis | { error: string }> {
  const lauf = reihe.then(() => uebernehmen(deps, wunsch));
  reihe = lauf.catch(() => undefined);
  return lauf;
}

async function uebernehmen(deps: BesteDeps, wunsch: BesteWunsch): Promise<BesteErgebnis | { error: string }> {
  const { gateway } = deps;
  const ab = wunsch.mindestScore ?? RADAR_PASSEND_AB;
  const ausdruecklich = (wunsch.rechtsformen ?? []).length > 0;
  const formen = rechtsformenAbgleich(ausdruecklich ? wunsch.rechtsformen! : deps.vorgabe.formen);
  if (formen.unbekannt.length > 0) return { error: `Unbekannte Rechtsform: ${formen.unbekannt.join(", ")}.` };
  const erlaubt = new Set<string>(formen.bekannt);

  const liste = await kandidatenRangliste(gateway, deps.matchStore, { limit: RANGLISTE_ABRUF_MAX, vorgabe: ausdruecklich && istVollzugriff(deps.tier) ? null : deps.vorgabe });
  const { rows, weitere: verdeckt } = freePlanAusschnitt(deps.tier, liste.rows);
  const merkliste = new OffeneZuordnungen(deps.dir);
  const vermerkt = merkliste.lesen();

  const uebersprungen: Array<{ name: string; grund: string }> = [];
  const zuPruefen: CandidateListRow[] = [];
  for (const r of rows) {
    if (r.inMeinerListe || r.matchScore === null || r.matchScore < ab) continue;
    const alt = vermerkt.get(r.discoveryId);
    // Steht die Rechtsform noch nicht fest, entscheidet gleich der Registername.
    const form = r.rechtsform ?? alt?.form;
    if (erlaubt.size > 0 && form && !erlaubt.has(form)) continue;
    if (alt?.grund) uebersprungen.push({ name: r.name, grund: alt.grund });
    else if (erlaubt.size > 0 && form === null && alt) uebersprungen.push({ name: r.name, grund: formUnbekannt(r) });
    else if (!(r.ort ?? "").trim()) uebersprungen.push({ name: r.name, grund: "kein Ort bekannt" });
    else zuPruefen.push(r);
  }

  const gewaehlt = new Map<string, { name: string; ort: string | null; score: number; treffer: string }>();
  const paare: Array<{ discoveryId: string; companyId: string }> = [];
  const hinweise: string[] = [];
  const neueVermerke = new Map<string, Omit<Vermerk, "am">>();

  let geprueft = 0;
  while (gewaehlt.size < wunsch.anzahl && geprueft < zuPruefen.length && geprueft < PRUEFEN_MAX) {
    if (deps.signal?.aborted) return { error: "Abgebrochen, es wurde nichts übernommen." };
    // Etwas mehr als noetig nachschlagen (das legt nichts an), sonst braucht jeder Ausfall eine eigene Anfrage.
    const block = zuPruefen.slice(geprueft, geprueft + Math.min(ZUORDNEN_BATCH, Math.max(10, wunsch.anzahl - gewaehlt.size), PRUEFEN_MAX - geprueft));
    let register: Awaited<ReturnType<typeof imRegisterSuchen>>;
    try {
      register = await imRegisterSuchen(gateway, block.map(zeileFuerZuordnung));
    } catch (err) {
      return { error: `Abgleich mit dem Register fehlgeschlagen, es wurde nichts übernommen: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (register === null) return { error: "Der Server kennt diese Auswahl noch nicht. Bitte später noch einmal versuchen." };
    // Ab hier nur so viele auf einmal, wie noch fehlen: Eine Firma ohne Registereintrag wird dabei angelegt.
    for (let i = 0; i < block.length && gewaehlt.size < wunsch.anzahl; ) {
      const teil = block.slice(i, i + wunsch.anzahl - gewaehlt.size);
      const bestimmt = await Promise.all(
        teil.map(async (r, k): Promise<{ firma: Extract<Zugeordnet, { companyId: string }> } | { firma?: undefined; offen: string; vermerk: Omit<Vermerk, "am"> | null }> => {
          const z = register[i + k];
          if (z?.companyId && z.inMeinerListe) return { offen: "steht schon in „Meine Firmen“", vermerk: { grund: "steht schon in „Meine Firmen“" } };
          const form = z?.rechtsform ?? r.rechtsform;
          if (erlaubt.size > 0 && z && !z.fehler && !z.mehrdeutig.length && !(form && erlaubt.has(form))) return { offen: form ? `Rechtsform ${form}` : formUnbekannt(r), vermerk: { form: form ?? null } };
          const b = await firmaBestimmen(gateway, zeileFuerZuordnung(r), z);
          return b.companyId === null ? { offen: b.offen, vermerk: b.dauerhaft ? { grund: b.offen } : null } : { firma: b };
        }),
      );
      teil.forEach((r, k) => {
        const b = bestimmt[k]!;
        if (!b.firma) {
          uebersprungen.push({ name: r.name, grund: b.offen });
          if (b.vermerk) neueVermerke.set(r.discoveryId, b.vermerk);
          return;
        }
        const f = b.firma;
        paare.push({ discoveryId: r.discoveryId, companyId: f.companyId });
        const schon = gewaehlt.get(f.companyId);
        if (schon) return void uebersprungen.push({ name: r.name, grund: `gleiche Firma wie „${schon.treffer}“` });
        gewaehlt.set(f.companyId, { name: f.name, ort: f.ort, score: r.matchScore!, treffer: r.name });
        if (f.hinweis) hinweise.push(f.hinweis);
      });
      geprueft += teil.length;
      i += teil.length;
    }
  }
  merkliste.merken(neueVermerke);

  let transactionId: string | null = null;
  let ruhend = 0;
  if (gewaehlt.size > 0) {
    try {
      const r = await firmenImportieren(gateway, paare);
      transactionId = r.transactionId;
      ruhend = r.ruhend;
      for (const id of r.nichtGefunden) {
        const f = gewaehlt.get(id);
        if (f) uebersprungen.push({ name: f.treffer, grund: "in den Stammdaten nicht gefunden" });
        gewaehlt.delete(id);
      }
    } catch (err) {
      return { error: `Import fehlgeschlagen, es wurde nichts übernommen: ${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      await entscheidungenSpeichern(gateway, paare.filter((p) => gewaehlt.has(p.companyId)).map((p) => ({ discoveryId: p.discoveryId, decision: "imported" as const, reason: "Beste Treffer übernommen" })));
    } catch (err) {
      return { error: `Der Import läuft (Vorgang ${transactionId}), die Treffer stehen aber noch offen im Radar: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  const fehlen = wunsch.anzahl - gewaehlt.size;
  const vorratErschoepft = fehlen > 0 && geprueft >= zuPruefen.length;
  const rest = Math.max(0, zuPruefen.length - geprueft);
  const form = formen.bekannt.length > 0 ? ` (${formen.bekannt.join(", ")})` : "";
  return {
    gewuenscht: wunsch.anzahl,
    importiert: gewaehlt.size,
    transactionId,
    uebernommeneFirmen: [...gewaehlt].map(([companyId, f]) => ({ companyId, name: f.name, ort: f.ort, score: f.score })),
    uebersprungen: uebersprungen.slice(0, UEBERSPRUNGEN_MAX),
    weitereUebersprungen: Math.max(0, uebersprungen.length - UEBERSPRUNGEN_MAX),
    vorratErschoepft,
    ruhend,
    hinweis:
      (fehlen === 0
        ? `${gewaehlt.size} von ${wunsch.anzahl} übernommen.`
        : vorratErschoepft
          ? `${gewaehlt.size} von ${wunsch.anzahl} übernommen: Mehr offene Treffer ab ${ab} Punkten${form}, die eine neue Firma ergeben, hat der Radar gerade nicht.`
          : `${gewaehlt.size} von ${wunsch.anzahl} übernommen: Nach ${geprueft} geprüften Treffern war Schluss, ${rest} weitere sind noch offen.`) +
      (ruhend > 0 ? ` ${ruhend} davon ${ruhend === 1 ? "ruht" : "ruhen"}, weil das Kontingent voll ist.` : "") +
      (verdeckt > 0 ? ` Im kostenlosen Plan stehen nur die ${rows.length} sichtbaren Treffer zur Wahl.` : ""),
    hinweise,
  };
}

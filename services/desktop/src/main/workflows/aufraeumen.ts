// Neu importierte Firmen am Ende eines Laufs aufraeumen (PM-2026-0093, Werkzeug
// neue_firmen_aufraeumen): Verarbeitung aussetzen, ruhen lassen oder aus „Meine Firmen“ nehmen.
//
// Ein allgemeiner Baustein, den jeder Ablauf nutzen kann. Drei Zusagen:
//   1. Nur Firmen, die DIESER Lauf neu in „Meine Firmen“ gebracht hat. Dafuer merkt sich der Lauf
//      die Liste vor dem ersten Import (`vorher`) und vor jedem weiteren, was inzwischen dazukam
//      (`dazu`). Ist ein Stand nicht lesbar, bleiben die Firmen dieses Vorgangs unberuehrt.
//   2. Erst, wenn alle Schritte durch sind (also auch die Heute-Eintraege stehen) und alle Firmen
//      der Vorgaenge in jeder Stufe einen Endzustand haben. Bis dahin wartet der Lauf passiv wie an
//      einem Warten-Schritt, hoechstens AUFRAEUMEN_FRIST_TAGE; danach zaehlen nur die fertigen.
//   3. Heute-Eintraege ueberleben: Vorher schreibt die Heute-Liste Person, Wege und Anlass am
//      Eintrag fest (HeuteDienst.festhalten). Gelingt das nicht, bleibt die Firma, wo sie ist.

import * as yup from "yup";
import type { WorkflowAufraeumen, WorkflowImporte } from "../../shared/workflow-types";
import { bewertePipeline, fetchPipeline, WIEDERHOLUNG_FRIST_EINZELN_MS } from "../transaction-pipeline";

export const AUFRAEUMEN_FRIST_TAGE = 7;
const SEITE = 200;
const MAX_SEITEN = 100;

type Gateway = <T>(path: string) => Promise<T>;

export interface AufraeumZeile extends Record<string, unknown> {
  companyId: string;
  companyName: string;
  aktion: WorkflowAufraeumen["aktion"];
  ergebnis: "erledigt" | "ausgelassen" | "fehler";
  grund?: string;
}

const GETAN: Record<WorkflowAufraeumen["aktion"], string> = { aussetzen: "Verarbeitung ausgesetzt", ruhen: "Ruhen gelassen", entfernen: "Aus „Meine Firmen“ genommen" };

/** „alle Firmen ruhen lassen, die dieser Lauf neu importiert hat“ */
export function aufraeumSatz(aktion: WorkflowAufraeumen["aktion"], nurEingabe: boolean): string {
  const h = nurEingabe ? "hier ankommenden " : "";
  const was = aktion === "aussetzen" ? `die weitere Verarbeitung aller ${h}Firmen aussetzen` : aktion === "ruhen" ? `alle ${h}Firmen ruhen lassen` : `alle ${h}Firmen aus „Meine Firmen“ nehmen`;
  return `${was}, die dieser Lauf neu importiert hat`;
}

/** Werkzeuge, die Firmen neu in „Meine Firmen“ bringen und dafuer einen Vorgang anlegen. */
const IMPORTIERT = /^(import_(?!status$)|resolve_import_matches$|discovery_decide$|firma_finden$|linkedin_lead_uebernehmen$)/;
export const bringtFirmen = (werkzeug: string): boolean => IMPORTIERT.test(werkzeug);

const zeileSchema = yup.object({ companyId: yup.string().trim().min(1).required(), name: yup.string().nullable().optional() });

/**
 * „Meine Firmen“ vollstaendig (auch ruhende): companyId → Name. null = nicht vollstaendig lesbar.
 * Verschiebt sich die Liste waehrend des Blaetterns, fehlte sonst eine Firma und gaelte spaeter als
 * neu: Darum muss die Zahl der gelesenen zur Gesamtzahl passen, sonst wird einmal neu gelesen.
 */
export async function meineFirmen(request: Gateway): Promise<Map<string, string> | null> {
  return (await listeLesen(request)) ?? (await listeLesen(request));
}

async function listeLesen(request: Gateway): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  try {
    for (let seite = 1; seite <= MAX_SEITEN; seite++) {
      const r = await request<{ companies?: unknown[]; count?: unknown }>(`/v1/companies/matrix?pageNumber=${seite}&pageSize=${SEITE}`);
      if (!Array.isArray(r?.companies)) return null;
      for (const z of r.companies) {
        if (!zeileSchema.isValidSync(z)) return null;
        out.set(z.companyId, z.name?.trim() || z.companyId);
      }
      if (out.size >= SEITE * MAX_SEITEN) return null; // mehr liefert auch das Gateway nicht
      if (typeof r.count === "number" ? out.size >= r.count : r.companies.length < SEITE) return out;
      if (r.companies.length === 0) return null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Vorgangs-Kennungen aus dem Ergebnis eines Import-Werkzeugs (auch je Land einer). */
export function vorgaengeAus(ergebnis: unknown): string[] {
  const r = ergebnis as { transactionId?: unknown; vorgaenge?: Array<{ transactionId?: unknown } | null> } | null;
  const ids = [r?.transactionId, ...(Array.isArray(r?.vorgaenge) ? r.vorgaenge.map((v) => v?.transactionId) : [])];
  return [...new Set(ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0))];
}

/** Stand der Liste vor einem Import festhalten; Rueckgabe = was seit dem Laufbeginn dazukam (null = unbekannt). */
export async function bestandMerken(importe: WorkflowImporte, request: Gateway): Promise<string[] | null> {
  const liste = await meineFirmen(request);
  if (!liste) return null;
  if (!importe.vorher) {
    importe.vorher = [...liste.keys()];
    return [];
  }
  const vorher = new Set(importe.vorher);
  return [...liste.keys()].filter((id) => !vorher.has(id));
}

/**
 * Welche Firmen hat der Lauf neu gebracht? Es zaehlt der erste Vorgang, in dem die Firma vorkommt:
 * Stand sie davor schon in der Liste, war sie nicht neu.
 */
export function neueFirmen(importe: WorkflowImporte, firmenJeVorgang: Map<string, string[]>): string[] {
  const vorher = new Set(importe.vorher ?? []);
  const gesehen = new Set<string>();
  const neu: string[] = [];
  for (const v of importe.vorgaenge) {
    const dazu = v.dazu ? new Set(v.dazu) : null;
    for (const id of firmenJeVorgang.get(v.id) ?? []) {
      if (gesehen.has(id)) continue;
      gesehen.add(id);
      if (importe.vorher && dazu && !vorher.has(id) && !dazu.has(id)) neu.push(id);
    }
  }
  return neu;
}

export interface VorgangsLage {
  firmenJeVorgang: Map<string, string[]>;
  fertig: Set<string>;
  offen: number;
}

/** Stand aller Vorgaenge des Laufs; null = gerade nicht abrufbar. Ein geloeschter Vorgang (404) hat keine Firmen mehr. */
export async function vorgangsLage(importe: WorkflowImporte, request: Gateway): Promise<VorgangsLage | null> {
  const lage: VorgangsLage = { firmenJeVorgang: new Map(), fertig: new Set(), offen: 0 };
  const laeuft = new Set<string>();
  for (const v of importe.vorgaenge) {
    try {
      const b = bewertePipeline(await fetchPipeline(request, v.id), undefined, { fristMs: WIEDERHOLUNG_FRIST_EINZELN_MS });
      lage.firmenJeVorgang.set(v.id, b.firmen.map((f) => f.companyId));
      for (const f of b.firmen) (f.vollstaendig && (f.state === "completed" || f.state === "failed") ? lage.fertig : laeuft).add(f.companyId);
      lage.offen += Math.max(0, b.gesamt - b.firmen.length);
    } catch (err) {
      if (/Nicht gefunden|\b404\b/.test(err instanceof Error ? err.message : String(err))) continue;
      return null;
    }
  }
  // Steckt eine Firma in zwei Vorgaengen, ist sie erst fertig, wenn beide durch sind.
  for (const id of laeuft) lage.fertig.delete(id);
  lage.offen += laeuft.size;
  return lage;
}

export interface AufraeumDeps {
  request: Gateway;
  /** Eine Aktion an einer Firma ausfuehren; wirft bei Fehlern. */
  ausfuehren: (companyId: string, aktion: WorkflowAufraeumen["aktion"], grund: string) => Promise<void>;
  /** Heute-Eintraege der Firmen unabhaengig von der Firma speichern. */
  festhalten?: (companyIds: string[]) => Promise<Map<string, { eintraege: number; gesichert: boolean }>>;
}

const STAERKE: Record<WorkflowAufraeumen["aktion"], number> = { aussetzen: 1, ruhen: 2, entfernen: 3 };

/**
 * Aufraeumen: je neuer Firma genau eine Aktion (bestellen zwei Schritte verschiedene, gilt die
 * weiter gehende). Rueckgabe je Schritt; null = „Meine Firmen“ gerade nicht lesbar, spaeter erneut.
 */
export async function raeumeAuf(deps: AufraeumDeps, auftraege: WorkflowAufraeumen[], importe: WorkflowImporte, lage: VorgangsLage, workflowName: string, signal?: AbortSignal): Promise<Map<string, AufraeumZeile[]> | null> {
  const out = new Map<string, AufraeumZeile[]>(auftraege.map((a) => [a.node, []]));
  const neu = neueFirmen(importe, lage.firmenJeVorgang);
  if (neu.length === 0) return out;
  const liste = await meineFirmen(deps.request);
  if (!liste) return null;
  const jeFirma = new Map<string, WorkflowAufraeumen>();
  for (const a of [...auftraege].sort((x, y) => STAERKE[y.aktion] - STAERKE[x.aktion])) {
    for (const id of a.firmen ? neu.filter((x) => a.firmen!.includes(x)) : neu) if (!jeFirma.has(id)) jeFirma.set(id, a);
  }
  // Eintraege nur dort festschreiben, wo die Firma danach nicht mehr gepflegt wird.
  const zuSichern = [...jeFirma].filter(([id, a]) => a.aktion !== "aussetzen" && liste.has(id) && lage.fertig.has(id)).map(([id]) => id);
  const gesichert = deps.festhalten && zuSichern.length > 0 ? await deps.festhalten(zuSichern).catch(() => null) : new Map<string, { eintraege: number; gesichert: boolean }>();
  for (const [companyId, a] of jeFirma) {
    if (signal?.aborted) throw new Error("aborted");
    const basis = { companyId, companyName: liste.get(companyId) ?? companyId, aktion: a.aktion };
    const melde = (ergebnis: AufraeumZeile["ergebnis"], grund?: string): void => void out.get(a.node)!.push({ ...basis, ergebnis, ...(grund ? { grund } : {}) });
    if (!liste.has(companyId)) {
      melde("ausgelassen", "steht nicht mehr in „Meine Firmen“");
      continue;
    }
    if (!lage.fertig.has(companyId)) {
      melde("ausgelassen", `Verarbeitung nach ${AUFRAEUMEN_FRIST_TAGE} Tagen nicht abgeschlossen`);
      continue;
    }
    if (a.aktion !== "aussetzen" && (gesichert === null || gesichert.get(companyId)?.gesichert === false)) {
      melde("ausgelassen", "Heute-Einträge der Firma ließen sich nicht sichern");
      continue;
    }
    try {
      await deps.ausfuehren(companyId, a.aktion, `Workflow „${workflowName}“`);
      melde("erledigt");
    } catch (err) {
      melde("fehler", (err instanceof Error ? err.message : String(err)).slice(0, 200));
    }
  }
  return out;
}

/** „Ruhen gelassen: 12 neue Firmen, 2 ausgelassen“ */
export function aufraeumText(aktion: WorkflowAufraeumen["aktion"], zeilen: AufraeumZeile[]): string {
  const n = (e: AufraeumZeile["ergebnis"]): number => zeilen.filter((z) => z.ergebnis === e).length;
  const erledigt = n("erledigt");
  const teile = [`${GETAN[aktion]}: ${erledigt} neue ${erledigt === 1 ? "Firma" : "Firmen"}`];
  if (n("ausgelassen")) teile.push(`${n("ausgelassen")} ausgelassen`);
  if (n("fehler")) teile.push(`${n("fehler")} fehlgeschlagen`);
  return teile.join(", ");
}

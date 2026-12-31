// W1 — Tool-Ergebnis → Items (electron-frei, damit testbar).

import type { WorkflowItem } from "../../shared/workflow-types";
import { OUTPUT_LIST_KEYS } from "./catalog";

/**
 * Tool-Ergebnis → Items: outputPath, sonst bekannte Listen-Schluessel, sonst
 * das einzige Array-Feld, sonst ein Item. `hinweise` (optional) bekommt
 * Diagnose-Zeilen, z. B. wenn ein outputPath ins Leere zeigt — vorher
 * kamen dann still 0 Items heraus ("Radar-Kandidaten laden: 0 Items").
 */
export function resultToItems(result: unknown, outputPath: string | undefined, pairedIndex: number, hinweise?: string[]): WorkflowItem[] {
  const wrap = (rows: unknown[]): WorkflowItem[] =>
    rows.map((r) => ({ json: r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : { value: r }, pairedItem: { item: pairedIndex } }));
  if (result == null) return [];
  if (Array.isArray(result)) return wrap(result);
  if (typeof result !== "object") return [{ json: { value: result }, pairedItem: { item: pairedIndex } }];
  const obj = result as Record<string, unknown>;
  const listenFelder = Object.entries(obj).filter(([, v]) => Array.isArray(v)).map(([k, v]) => `${k} (${(v as unknown[]).length})`);
  const beschreibung = (): string => `Ergebnis-Felder: ${Object.keys(obj).join(", ") || "keine"}${listenFelder.length ? ` · Listen: ${listenFelder.join(", ")}` : ""}`;
  if (outputPath) {
    const v = outputPath.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), obj);
    if (Array.isArray(v)) return wrap(v);
    if (v && typeof v === "object") return [{ json: v as Record<string, unknown>, pairedItem: { item: pairedIndex } }];
    hinweise?.push(`outputPath „${outputPath}“ nicht im Ergebnis gefunden — ${beschreibung()}; es wird auf die bekannte Liste zurueckgegriffen.`);
  }
  for (const k of OUTPUT_LIST_KEYS) {
    if (Array.isArray(obj[k])) {
      if ((obj[k] as unknown[]).length === 0) hinweise?.push(`Tool lieferte eine leere Liste „${k}“${typeof obj.hinweis === "string" ? ` — ${obj.hinweis}` : ""}.`);
      return wrap(obj[k] as unknown[]);
    }
  }
  const einzige = Object.entries(obj).filter(([, v]) => Array.isArray(v));
  // Nur eine Huelle (Liste plus Angaben wie total/hinweis) wird entfaltet. Ein Objekt mit
  // eigenen Unterobjekten ist ein Datensatz (z. B. eine Firma mit sicCodes): bleibt EIN Item
  // (PM-2026-0067: company_get wurde an seinen Branchencodes aufgefaechert).
  const istDatensatz = Object.values(obj).some((v) => v && typeof v === "object" && !Array.isArray(v));
  if (einzige.length === 1 && !istDatensatz) {
    hinweise?.push(`Liste unter „${einzige[0]![0]}“ verwendet (kein bekannter Listen-Schluessel).`);
    return wrap(einzige[0]![1] as unknown[]);
  }
  return [{ json: obj, pairedItem: { item: pairedIndex } }];
}

export interface Uebersprungen {
  wer: string;
  grund: string;
}

/**
 * Eintraege eines Tool-Ergebnisses, die das Werkzeug selbst ausgelassen hat (status "uebersprungen"
 * mit grund, z. B. heute_vormerken). Der Schritt gilt trotzdem als erfolgreich; ohne Hinweis am Lauf
 * fiel das Fehlen niemandem auf (PM-2026-0121).
 */
export function uebersprungeneAus(result: unknown): Uebersprungen[] {
  if (!result || typeof result !== "object") return [];
  const listen = Array.isArray(result) ? [result] : Object.values(result).filter(Array.isArray);
  return (listen.flat() as unknown[]).flatMap((x) => {
    const z = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    if (z.status !== "uebersprungen" || typeof z.grund !== "string" || !z.grund) return [];
    const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
    const firma = text(z.companyName) || text(z.companyId);
    const person = text(z.person);
    return [{ wer: person && firma ? `${person}, ${firma}` : person || firma, grund: z.grund }];
  });
}

/** Je Grund ein Satz mit Anzahl und den ersten fuenf Namen. */
export function uebersprungenHinweise(liste: Uebersprungen[]): string[] {
  const jeGrund = new Map<string, string[]>();
  for (const u of liste) jeGrund.set(u.grund, [...(jeGrund.get(u.grund) ?? []), u.wer]);
  return [...jeGrund].map(([grund, alle]) => {
    const namen = [...new Set(alle.filter(Boolean))];
    const wer = namen.length > 0 ? ` (${namen.slice(0, 5).join("; ")}${namen.length > 5 ? "; …" : ""})` : "";
    return `${alle.length === 1 ? "Ein Eintrag" : `${alle.length} Einträge`} übersprungen${wer}: ${grund}`;
  });
}

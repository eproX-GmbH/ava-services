// W1 — Tool-Ergebnis → Items (electron-frei, damit testbar).

import type { WorkflowItem } from "../../shared/workflow-types";
import { OUTPUT_LIST_KEYS } from "./catalog";

/**
 * Tool-Ergebnis → Items: outputPath, sonst bekannte Listen-Schluessel, sonst
 * das einzige Array-Feld, sonst ein Item. `hinweise` (optional) bekommt
 * Diagnose-Zeilen, z. B. wenn ein outputPath ins Leere zeigt — vorher
 * kamen dann still 0 Items heraus ("Radar-Kandidaten laden: 0 Items").
 * `einEintrag`: Das Ergebnis beschreibt eine Sache (ergebnisfelder.ts istEinEintrag), nie aufteilen.
 */
export function resultToItems(result: unknown, outputPath: string | undefined, pairedIndex: number, hinweise?: string[], einEintrag = false): WorkflowItem[] {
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
  if (einEintrag) return [{ json: obj, pairedItem: { item: pairedIndex } }];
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
  /** Angabe, die fuer die Entscheidung fehlte (z. B. "alter"); steht dann auch in der Zusammenfassung. */
  fehlt?: string;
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
    return [{ wer: person && firma ? `${person}, ${firma}` : person || firma, grund: z.grund, ...(typeof z.fehlt === "string" ? { fehlt: z.fehlt } : {}) }];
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

// ---- Filter und Verzweigung: wer faellt heraus, und warum? (Befund Patrick 2027-01-01) ----------

/** Person und Firma eines Eintrags, wie ein Mensch sie nennt; "" = nicht erkennbar. */
export function werIst(...quellen: ReadonlyArray<Record<string, unknown> | null | undefined>): string {
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  for (const j of quellen) {
    if (!j) continue;
    const person = text(j.personName) || text(j.person);
    const firma = text(j.firma) || text(j.companyName);
    const name = text(j.name) || text(j.headline) || text(j.betreff);
    const wer = person ? (firma ? `${person}, ${firma}` : person) : name ? (firma && firma !== name ? `${name}, ${firma}` : name) : firma;
    if (wer) return wer;
  }
  for (const j of quellen) if (text(j?.companyId)) return text(j!.companyId);
  return "";
}

export interface Aussortiert {
  wer: string;
  /** Angaben aus der Bedingung, die bei diesem Eintrag fehlten. */
  fehlt: string[];
}

/** Hoechstens fuenf Namen in Klammern, sonst nichts. */
export function namenKlammer(namen: string[]): string {
  const eindeutig = [...new Set(namen.filter(Boolean))];
  return eindeutig.length === 0 ? "" : ` (${eindeutig.slice(0, 5).join("; ")}${eindeutig.length > 5 ? "; …" : ""})`;
}

const eintraege = (n: number): string => (n === 1 ? "einem Eintrag" : `${n} Einträgen`);

/** Je fehlender Angabe die Eintraege, haeufigste zuerst. */
function jeAngabe(liste: Aussortiert[]): Array<[string, Aussortiert[]]> {
  const je = new Map<string, Aussortiert[]>();
  for (const a of liste) for (const f of a.fehlt) je.set(f, [...(je.get(f) ?? []), a]);
  return [...je].sort((a, b) => b[1].length - a[1].length);
}

/**
 * Saetze fuer das Protokoll eines Filters. `zusammenfassung` ist der eine Satz fuer den ganzen Lauf:
 * nur, wenn jemand mangels einer Angabe herausfiel oder mit einem Ersatzwert durchkam.
 */
export function filterHinweise(schritt: string, gesamt: number, aussortiert: Aussortiert[], durchgelassen: Aussortiert[]): { hinweise: string[]; zusammenfassung: string | null } {
  const hinweise: string[] = [];
  const kurz: string[] = [];
  if (aussortiert.length > 0) hinweise.push(`${aussortiert.length} von ${gesamt} aussortiert${namenKlammer(aussortiert.map((a) => a.wer))}.`);
  for (const [feld, wen] of jeAngabe(aussortiert)) {
    const s = `Bei ${eintraege(wen.length)} fehlt die Angabe „${feld}“${namenKlammer(wen.map((a) => a.wer))}`;
    hinweise.push(`${s}; aussortiert.`);
    kurz.push(`${s}, deshalb aussortiert`);
  }
  for (const [feld, wen] of jeAngabe(durchgelassen)) {
    const s = `Bei ${eintraege(wen.length)} fehlt die Angabe „${feld}“${namenKlammer(wen.map((a) => a.wer))}`;
    hinweise.push(`${s}; mit dem Ersatzwert der Bedingung geprüft und durchgelassen.`);
    kurz.push(`${s}, trotzdem durchgelassen`);
  }
  return { hinweise, zusammenfassung: kurz.length > 0 ? `Schritt „${schritt}“: ${kurz.slice(0, 2).join("; ")}` : null };
}

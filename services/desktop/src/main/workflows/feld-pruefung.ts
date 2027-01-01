// Gibt es das Feld an dieser Stelle ueberhaupt? Beim Speichern eines Ablaufs (Befund Patrick
// 2027-01-01: Nach der Personensuche stand das Alter nicht mehr in $json, der Filter liess alle
// fallen, und niemand erfuhr es) und im Lauf: welche Angabe einem aussortierten Eintrag fehlte.
//
// Die Pruefung verfolgt je Schritt, welche Felder in $json ankommen. Beanstandet wird nur, was sicher
// falsch ist: Sobald ein Schritt davor unbekannte Felder liefern kann, bleibt sie still.

import type jsep from "jsep";
import type { WorkflowDefinition, WorkflowNode } from "../../shared/workflow-types";
import { ausdruckBaum, evalKnoten, EXPR_RE, type ExpressionContext } from "./expressions";
import { felderAusSchema } from "./ergebnisfelder";
import type { WorkflowErgebnisFelder } from "../../shared/workflow-types";

export interface FeldBezug {
  /** Schritt, aus dem gelesen wird; null = $json (der Schritt davor). */
  schritt: string | null;
  feld: string;
  /** Voller Zugriff, auswertbar. */
  knoten: jsep.Expression;
}

const istKnoten = (v: unknown): v is jsep.Expression => Boolean(v) && typeof v === "object" && typeof (v as { type?: unknown }).type === "string";
const nameVon = (m: jsep.MemberExpression): string | null =>
  m.computed ? (m.property.type === "Literal" && typeof (m.property as jsep.Literal).value === "string" ? String((m.property as jsep.Literal).value) : null) : (m.property as jsep.Identifier).name;

/** $json.X, $('N').item.json.X, $('N').first().json.X, $input.first().json.X; sonst null. */
function alsFeldBezug(n: jsep.Expression): FeldBezug | null {
  if (n.type !== "MemberExpression") return null;
  const m = n as jsep.MemberExpression;
  const feld = nameVon(m);
  if (!feld) return null;
  if (m.object.type === "Identifier" && (m.object as jsep.Identifier).name === "$json") return { schritt: null, feld, knoten: n };
  if (m.object.type !== "MemberExpression") return null;
  const json = m.object as jsep.MemberExpression;
  if (nameVon(json) !== "json") return null;
  let basis: jsep.Expression = json.object;
  if (basis.type === "CallExpression" && (basis as jsep.CallExpression).callee.type === "MemberExpression") basis = (basis as jsep.CallExpression).callee;
  if (basis.type !== "MemberExpression" || !["item", "first", "last"].includes(nameVon(basis as jsep.MemberExpression) ?? "")) return null;
  const quelle = (basis as jsep.MemberExpression).object;
  if (quelle.type === "Identifier" && (quelle as jsep.Identifier).name === "$input") return { schritt: null, feld, knoten: n };
  if (quelle.type === "CallExpression") {
    const c = quelle as jsep.CallExpression;
    const arg = c.arguments[0];
    if (c.callee.type === "Identifier" && (c.callee as jsep.Identifier).name === "$" && arg?.type === "Literal") return { schritt: String((arg as jsep.Literal).value), feld, knoten: n };
  }
  return null;
}

/**
 * Feldzugriffe eines Ausdrucks in Gruppen. Eine Gruppe sind Alternativen (`a ?? b`): Es genuegt,
 * wenn es eine davon gibt. `ersatz` = am Ende der Kette steht ein fester Wert (`alter ?? 0`).
 */
export function feldGruppen(baum: jsep.Expression): Array<{ bezuege: FeldBezug[]; ersatz: boolean }> {
  const aus: Array<{ bezuege: FeldBezug[]; ersatz: boolean }> = [];
  const lauf = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(lauf);
    if (!istKnoten(n)) return;
    const einzeln = alsFeldBezug(n);
    if (einzeln) {
      aus.push({ bezuege: [einzeln], ersatz: false });
      return;
    }
    if (n.type === "BinaryExpression" && ["??", "||"].includes((n as jsep.BinaryExpression).operator)) {
      const glieder: jsep.Expression[] = [];
      const kette = (x: jsep.Expression): void => {
        if (x.type === "BinaryExpression" && ["??", "||"].includes((x as jsep.BinaryExpression).operator)) {
          kette((x as jsep.BinaryExpression).left);
          kette((x as jsep.BinaryExpression).right);
        } else glieder.push(x);
      };
      kette(n);
      const bezuege = glieder.map(alsFeldBezug);
      const letztes = glieder.at(-1)!;
      if (bezuege.some(Boolean) && glieder.every((g, i) => bezuege[i] || (g === letztes && ["Literal", "TemplateLiteral", "ArrayExpression", "UnaryExpression"].includes(g.type)))) {
        aus.push({ bezuege: bezuege.filter((b): b is FeldBezug => b !== null), ersatz: bezuege.at(-1) === null });
        return;
      }
    }
    for (const v of Object.values(n)) if (v && typeof v === "object") lauf(v);
  };
  lauf(baum);
  return aus;
}

// ---- Im Lauf: welche Angabe fehlte? ----------------------------------------------

/** Felder der Bedingung, zu denen dieser Eintrag keine Angabe hat (`ersatz` = ein fester Wert sprang ein). */
export function fehlendeAngaben(bedingung: string, ectx: ExpressionContext): Array<{ feld: string; ersatz: boolean; schritt: string | null }> {
  let baum: jsep.Expression;
  try {
    baum = ausdruckBaum(bedingung);
  } catch {
    return [];
  }
  const aus = new Map<string, { feld: string; ersatz: boolean; schritt: string | null }>();
  for (const g of feldGruppen(baum)) {
    const leer = g.bezuege.every((b) => {
      try {
        const v = evalKnoten(b.knoten, ectx);
        return v === null || v === undefined || v === "";
      } catch {
        return false;
      }
    });
    if (leer) aus.set(g.bezuege[0]!.feld, { feld: g.bezuege[0]!.feld, ersatz: g.ersatz, schritt: g.bezuege[0]!.schritt });
  }
  return [...aus.values()];
}

// ---- Beim Speichern: gibt es das Feld? ---------------------------------------------

interface Sicht {
  felder: Set<string>;
  /** Abschliessend bekannt. */
  voll: boolean;
}
const UNBEKANNT = (): Sicht => ({ felder: new Set(), voll: false });
const WARTEN = ["companyId", "state", "vollstaendig", "fehlgeschlageneStufen", "fehler", "wirdWiederholt", "gewarteteStufen", "transactionId", "verarbeitung", "stellvertreter"];

export interface FeldProblem {
  node: string;
  message: string;
}

/** Felder, die es an der Stelle sicher nicht gibt, mit dem Schritt, der sie hat. */
export function feldPruefung(def: Pick<WorkflowDefinition, "nodes" | "connections">, werkzeugFelder: (werkzeug: string, outputPath?: string) => WorkflowErgebnisFelder | null): FeldProblem[] {
  const knoten = new Map(def.nodes.map((n) => [n.name, n]));
  const vorgaenger = new Map<string, string[]>();
  for (const [von, k] of Object.entries(def.connections ?? {})) for (const t of (k?.main ?? []).flat()) if (t?.node) vorgaenger.set(t.node, [...(vorgaenger.get(t.node) ?? []), von]);

  const fertig = new Map<string, Sicht>();
  const unterwegs = new Set<string>();
  const eingang = (name: string): Sicht => {
    const von = vorgaenger.get(name) ?? [];
    if (von.length === 0) return UNBEKANNT();
    const sichten = von.map(ausgang);
    return { felder: new Set(sichten.flatMap((s) => [...s.felder])), voll: sichten.every((s) => s.voll) };
  };
  const ausgang = (name: string): Sicht => {
    const da = fertig.get(name);
    if (da) return da;
    const n = knoten.get(name);
    if (!n || unterwegs.has(name)) return UNBEKANNT();
    unterwegs.add(name);
    const s = rechne(n);
    unterwegs.delete(name);
    // Bei Fehlerbehandlung reicht der Schritt die Eingabe durch (mit `error`).
    if (n.onError === "continue" || n.onError === "errorOutput") {
      const e = eingang(name);
      for (const f of e.felder) s.felder.add(f);
      s.felder.add("error");
      s.voll = s.voll && e.voll;
    }
    fertig.set(name, s);
    return s;
  };
  const rechne = (n: WorkflowNode): Sicht => {
    if (n.disabled) return eingang(n.name);
    const p = n.parameters ?? {};
    switch (n.type) {
      case "filter": case "if": case "switch": case "human": case "note": case "loop": case "merge": {
        const e = eingang(n.name);
        return { felder: new Set(e.felder), voll: e.voll };
      }
      case "transform": {
        const eigene = Object.keys((p.fields as Record<string, unknown> | undefined) ?? {});
        if (p.keepOnly === true) return { felder: new Set(eigene), voll: true };
        const e = eingang(n.name);
        return { felder: new Set([...e.felder, ...eigene]), voll: e.voll };
      }
      case "ai": {
        const schema = p.outputSchema as { additionalProperties?: unknown } | undefined;
        const eigene = Object.keys(felderAusSchema(schema, "", 1));
        const offen = eigene.length === 0 || (schema?.additionalProperties !== undefined && schema.additionalProperties !== false);
        if (n.mode === "allItems") return { felder: new Set(eigene), voll: !offen };
        const e = eingang(n.name);
        return { felder: new Set([...e.felder, ...eigene, "name"]), voll: e.voll && !offen };
      }
      case "wait": {
        if (typeof p.transactionId === "string" && p.transactionId.trim()) return { felder: new Set(WARTEN), voll: true };
        // Ohne Vorgangs-Angabe entscheidet erst der Lauf (Zeit abwarten oder Vorgang aus dem Eintrag).
        const e = eingang(n.name);
        return { felder: new Set([...e.felder, ...WARTEN]), voll: e.voll };
      }
      case "subworkflow":
        return { felder: new Set(["subExecutionId", "status", "firma", "summary", "ergebnis", "error"]), voll: true };
      case "tool": {
        const f = werkzeugFelder(String(p.tool ?? ""), typeof p.outputPath === "string" ? p.outputPath : undefined);
        if (!f) return UNBEKANNT();
        // companyId und discoveryId traegt der Lauf vom Eintrag davor weiter.
        return { felder: new Set([...Object.keys(f.felder), "companyId", "discoveryId"]), voll: f.vollstaendig };
      }
      default:
        return UNBEKANNT();
    }
  };

  const aus: FeldProblem[] = [];
  for (const n of def.nodes) {
    if (n.disabled || n.type === "note" || n.type === "trigger") continue;
    const gemeldet = new Set<string>();
    for (const baum of baeume(n)) {
      for (const g of feldGruppen(baum)) {
        const fehlt = (b: FeldBezug): boolean => {
          if (b.schritt !== null && !knoten.has(b.schritt)) return false; // meldet validateDefinition
          const s = b.schritt === null ? eingang(n.name) : ausgang(b.schritt);
          return s.voll && !s.felder.has(b.feld);
        };
        if (!g.bezuege.every(fehlt)) continue;
        const b = g.bezuege[0]!;
        const wo = b.schritt === null ? `$json.${b.feld}` : `$('${b.schritt}').item.json.${b.feld}`;
        if (gemeldet.has(wo)) continue;
        gemeldet.add(wo);
        const s = b.schritt === null ? eingang(n.name) : ausgang(b.schritt);
        // Wer davor liefert das Feld? Naechster Schritt zuerst.
        const quelle = davor(n.name, vorgaenger).find((v) => v !== b.schritt && ausgang(v).felder.has(b.feld) && !(vorgaenger.get(n.name) ?? []).includes(v));
        const von = b.schritt ?? (vorgaenger.get(n.name) ?? []).join("“ / „");
        aus.push({
          node: n.name,
          message:
            `Die Angabe „${b.feld}“ gibt es hier nicht (${wo}): Der Schritt „${von}“ liefert ${[...s.felder].sort().slice(0, 40).join(", ") || "keine benannten Felder"}. ` +
            (quelle ? `„${b.feld}“ kommt aus dem Schritt „${quelle}“: {{ $('${quelle}').item.json.${b.feld} }}.` : "Ein vorhandenes Feld verwenden oder den Schritt ergänzen, der die Angabe liefert."),
        });
      }
    }
  }
  return aus;
}

/** Alle Schritte vor `name`, naechste zuerst. */
function davor(name: string, vorgaenger: Map<string, string[]>): string[] {
  const aus: string[] = [];
  const gesehen = new Set([name]);
  let ebene = vorgaenger.get(name) ?? [];
  while (ebene.length > 0) {
    const weiter: string[] = [];
    for (const v of ebene) {
      if (gesehen.has(v)) continue;
      gesehen.add(v);
      aus.push(v);
      weiter.push(...(vorgaenger.get(v) ?? []));
    }
    ebene = weiter;
  }
  return aus;
}

function baeume(n: WorkflowNode): jsep.Expression[] {
  const quellen: string[] = [];
  const lauf = (v: unknown): void => {
    if (typeof v === "string") for (const m of v.matchAll(EXPR_RE)) quellen.push(m[1]!);
    else if (Array.isArray(v)) v.forEach(lauf);
    else if (v && typeof v === "object") Object.values(v).forEach(lauf);
  };
  lauf(n.parameters);
  // Bedingungen gelten auch ohne {{ }} als Ausdruck.
  const c = n.parameters?.condition;
  if ((n.type === "filter" || n.type === "if") && typeof c === "string" && !c.includes("{{")) quellen.push(c);
  return quellen.flatMap((q) => {
    try {
      return [ausdruckBaum(q)];
    } catch {
      return [];
    }
  });
}

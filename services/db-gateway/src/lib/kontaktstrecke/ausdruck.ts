// Kontaktstrecke KS3: kleine, sichere Ausdrucks-Sprache fuer Bewertungsformeln
// (docs/PLAN_KONTAKTSTRECKE.md). Schreibweise wie die Ausdruecke der Workflows
// (Zahlen, Vergleiche, &&, ||, ??, ?:), aber ohne Zugriff auf irgendetwas ausser den
// Katalogfeldern und einer festen Liste von Funktionen. Gerechnet wird ohne KI.
//
// Unbekannt ist ein eigener Wert (null) und pflanzt sich fort: 5 + unbekannt =
// unbekannt, unbekannt > 3 = unbekannt. Mit `??` setzt die Formel einen Ersatzwert,
// mit `bekannt(x)` fragt sie danach.

export type Wert = number | string | boolean | null;
export type Nachschlagen = (feld: string) => Wert;

type Token = { t: "zahl"; v: number } | { t: "text"; v: string } | { t: "name"; v: string } | { t: "op"; v: string } | { t: "ende" };

const OPS = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "??", "+", "-", "*", "/", "%", "<", ">", "!", "?", ":", "(", ")", ","];
const MAX_TIEFE = 40;
const MAX_LAENGE = 600;

export class AusdruckFehler extends Error {}

function zerlege(src: string): Token[] {
  if (src.length > MAX_LAENGE) throw new AusdruckFehler(`Formel zu lang (höchstens ${MAX_LAENGE} Zeichen).`);
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^[0-9]+(?:\.[0-9]+)?/.exec(src.slice(i)) ?? /^\.[0-9]+/.exec(src.slice(i));
      if (!m) throw new AusdruckFehler(`Zahl nicht lesbar bei Zeichen ${i + 1}.`);
      out.push({ t: "zahl", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const ende = src.indexOf(c, i + 1);
      if (ende < 0) throw new AusdruckFehler("Text ohne schließendes Anführungszeichen.");
      out.push({ t: "text", v: src.slice(i + 1, ende) });
      i = ende + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: "name", v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new AusdruckFehler(`Unerwartetes Zeichen „${c}“ an Stelle ${i + 1}.`);
    out.push({ t: "op", v: op });
    i += op.length;
  }
  out.push({ t: "ende" });
  return out;
}

type Knoten =
  | { k: "wert"; v: Wert }
  | { k: "feld"; name: string }
  | { k: "ruf"; name: string; args: Knoten[] }
  | { k: "un"; op: string; a: Knoten }
  | { k: "bin"; op: string; a: Knoten; b: Knoten }
  | { k: "wenn"; c: Knoten; a: Knoten; b: Knoten };

const FUNKTIONEN = new Set(["min", "max", "abs", "round", "clamp", "linear", "wenn", "bekannt", "anteil"]);
const KONSTANTEN: Record<string, Wert> = { true: true, false: false, null: null, ja: true, nein: false };

class Leser {
  private p = 0;
  constructor(private readonly t: Token[]) {}

  private schau(): Token { return this.t[this.p]!; }
  private nimm(): Token { return this.t[this.p++]!; }
  private istOp(v: string): boolean { const x = this.schau(); return x.t === "op" && x.v === v; }
  private erwarte(v: string): void { if (!this.istOp(v)) throw new AusdruckFehler(`„${v}“ erwartet.`); this.p++; }

  lies(): Knoten {
    const k = this.ausdruck(0);
    if (this.schau().t !== "ende") throw new AusdruckFehler("Formel geht nach dem Ende weiter; fehlt ein Rechenzeichen?");
    return k;
  }

  private ausdruck(tiefe: number): Knoten {
    if (tiefe > MAX_TIEFE) throw new AusdruckFehler("Formel zu tief verschachtelt.");
    const c = this.binaer(0, tiefe + 1);
    if (!this.istOp("?")) return c;
    this.p++;
    const a = this.ausdruck(tiefe + 1);
    this.erwarte(":");
    const b = this.ausdruck(tiefe + 1);
    return { k: "wenn", c, a, b };
  }

  private static readonly STUFEN: string[][] = [["??"], ["||"], ["&&"], ["==", "!=", "===", "!=="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"]];

  private binaer(stufe: number, tiefe: number): Knoten {
    if (stufe >= Leser.STUFEN.length) return this.unaer(tiefe);
    let a = this.binaer(stufe + 1, tiefe);
    for (;;) {
      const x = this.schau();
      if (x.t !== "op" || !Leser.STUFEN[stufe]!.includes(x.v)) return a;
      this.p++;
      a = { k: "bin", op: x.v, a, b: this.binaer(stufe + 1, tiefe) };
    }
  }

  private unaer(tiefe: number): Knoten {
    if (tiefe > MAX_TIEFE) throw new AusdruckFehler("Formel zu tief verschachtelt.");
    if (this.istOp("-") || this.istOp("!")) {
      const op = (this.nimm() as { v: string }).v;
      return { k: "un", op, a: this.unaer(tiefe + 1) };
    }
    return this.einfach(tiefe);
  }

  private einfach(tiefe: number): Knoten {
    const x = this.nimm();
    if (x.t === "zahl") return { k: "wert", v: x.v };
    if (x.t === "text") return { k: "wert", v: x.v };
    if (x.t === "op" && x.v === "(") {
      const k = this.ausdruck(tiefe + 1);
      this.erwarte(")");
      return k;
    }
    if (x.t === "name") {
      if (this.istOp("(")) {
        if (!FUNKTIONEN.has(x.v)) throw new AusdruckFehler(`Unbekannte Funktion „${x.v}“. Erlaubt: ${[...FUNKTIONEN].join(", ")}.`);
        this.p++;
        const args: Knoten[] = [];
        if (!this.istOp(")")) {
          do args.push(this.ausdruck(tiefe + 1));
          while (this.istOp(",") && ++this.p);
        }
        this.erwarte(")");
        return { k: "ruf", name: x.v, args };
      }
      if (x.v in KONSTANTEN) return { k: "wert", v: KONSTANTEN[x.v]! };
      return { k: "feld", name: x.v };
    }
    throw new AusdruckFehler("Wert, Feld oder Klammer erwartet.");
  }
}

const zahl = (w: Wert): number | null => (typeof w === "number" && Number.isFinite(w) ? w : typeof w === "boolean" ? (w ? 1 : 0) : null);

function gleich(a: Wert, b: Wert): boolean {
  if (typeof a === "string" && typeof b === "string") return a.trim().toLowerCase() === b.trim().toLowerCase();
  if (typeof a === "boolean" || typeof b === "boolean") return zahl(a) === zahl(b);
  return a === b;
}

function werte(k: Knoten, nach: Nachschlagen): Wert {
  switch (k.k) {
    case "wert": return k.v;
    case "feld": return nach(k.name);
    case "wenn": {
      const c = werte(k.c, nach);
      if (c === null) return null;
      return werte(c ? k.a : k.b, nach);
    }
    case "un": {
      const a = werte(k.a, nach);
      if (a === null) return null;
      if (k.op === "!") return !a;
      const n = zahl(a);
      return n === null ? null : -n;
    }
    case "bin": {
      if (k.op === "??") {
        const a = werte(k.a, nach);
        return a === null ? werte(k.b, nach) : a;
      }
      const a = werte(k.a, nach);
      // Kurzschluss: falsch && unbekannt = falsch, wahr || unbekannt = wahr.
      if (k.op === "&&") { if (a === false) return false; const b = werte(k.b, nach); if (b === false) return false; return a === null || b === null ? null : Boolean(a) && Boolean(b); }
      if (k.op === "||") { if (a === true) return true; const b = werte(k.b, nach); if (b === true) return true; return a === null || b === null ? null : Boolean(a) || Boolean(b); }
      const b = werte(k.b, nach);
      if (a === null || b === null) return null;
      if (k.op === "==" || k.op === "===") return gleich(a, b);
      if (k.op === "!=" || k.op === "!==") return !gleich(a, b);
      const x = zahl(a);
      const y = zahl(b);
      if (x === null || y === null) return null;
      switch (k.op) {
        case "+": return x + y;
        case "-": return x - y;
        case "*": return x * y;
        case "/": return y === 0 ? null : x / y;
        case "%": return y === 0 ? null : x % y;
        case "<": return x < y;
        case "<=": return x <= y;
        case ">": return x > y;
        case ">=": return x >= y;
      }
      return null;
    }
    case "ruf": {
      if (k.name === "bekannt") return k.args.length === 1 ? werte(k.args[0]!, nach) !== null : null;
      if (k.name === "anteil") {
        if (k.args.length === 0) return null;
        return k.args.filter((a) => werte(a, nach) !== null).length / k.args.length;
      }
      if (k.name === "wenn") {
        if (k.args.length !== 3) throw new AusdruckFehler("wenn(bedingung, dann, sonst) braucht drei Angaben.");
        const c = werte(k.args[0]!, nach);
        return c === null ? null : werte(c ? k.args[1]! : k.args[2]!, nach);
      }
      const z = k.args.map((a) => zahl(werte(a, nach)));
      if (z.some((n) => n === null)) return null;
      const n = z as number[];
      switch (k.name) {
        case "min": return n.length ? Math.min(...n) : null;
        case "max": return n.length ? Math.max(...n) : null;
        case "abs": return n.length === 1 ? Math.abs(n[0]!) : null;
        case "round": return n.length >= 1 ? (n[1] ? Math.round(n[0]! * 10 ** n[1]) / 10 ** n[1] : Math.round(n[0]!)) : null;
        case "clamp": return n.length === 3 ? Math.min(n[2]!, Math.max(n[1]!, n[0]!)) : null;
        // linear(x, von, bis): 0 bei von, 1 bei bis, dazwischen gerade; funktioniert auch fallend (von > bis).
        case "linear": return n.length === 3 && n[1] !== n[2] ? Math.min(1, Math.max(0, (n[0]! - n[1]!) / (n[2]! - n[1]!))) : null;
      }
      return null;
    }
  }
}

/** Prueft eine Formel, ohne sie auszurechnen. Liefert null oder den Fehlertext. */
export function pruefeFormel(formel: string): string | null {
  try {
    new Leser(zerlege(formel)).lies();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Felder, die eine Formel verwendet. */
export function felderIn(formel: string): string[] {
  try {
    const t = zerlege(formel);
    const out = new Set<string>();
    t.forEach((x, i) => {
      if (x.t !== "name" || x.v in KONSTANTEN) return;
      const danach = t[i + 1];
      if (danach && danach.t === "op" && danach.v === "(") return;
      out.add(x.v);
    });
    return [...out];
  } catch {
    return [];
  }
}

export function rechne(formel: string, nach: Nachschlagen): Wert {
  return werte(new Leser(zerlege(formel)).lies(), nach);
}

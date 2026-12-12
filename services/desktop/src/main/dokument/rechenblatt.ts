// Rechenblatt: benannte Formeln als Einstellung an einer Vorlage.
//
// Ein Rechenblatt ist eine Liste von Zeilen { id, bezeichnung, formel, format }.
// Gerechnet wird mit der Ausdrucks-Sprache der Workflows (workflows/expressions.ts),
// von oben nach unten: spaetere Zeilen duerfen fruehere ueber ihre id verwenden.
// Das Ergebnis ist ein Tabellen-Baustein fuer das Dokument.
//
// Grundsaetze:
//   - Kein KI-Aufruf, kein Zufall, keine Uhrzeit: gleiche Eingaben, gleiches Ergebnis.
//   - Fehlt eine Eingangsgroesse, gibt es einen Fehler mit ihrem Namen. Es wird nie
//     ein Wert angenommen; auch eine Zeile, die keine endliche Zahl ergibt, ist ein Fehler.
//   - Zahlen werden von Hand formatiert (deutsche Schreibweise), damit das Ergebnis
//     nicht von der Sprachunterstuetzung der Laufzeit abhaengt.
//
// Namen in Formeln: Eingangsgroessen und fruehere Zeilen stehen als blosse Namen
// bereit (beitrag * 12) und zusaetzlich unter $json.name bzw. $vars.name. Die
// blossen Namen laufen ueber denselben Weg, den die Ausdrucks-Sprache fuer die
// Parameter von Pfeilfunktionen nutzt (`locals` am Kontext); scripts/test-dokument.mts
// prueft das mit, falls sich dort etwas aendert.

import { ausdrucksProbleme, evaluate, type ExpressionContext } from "../workflows/expressions";
import { NAME_RE, type Rechenblatt, type RechenblattZeile, type RechenEingaben, type RechenFormat, type TabellenBaustein } from "./typen";

export type RechenFehlerArt = "fehlende-groesse" | "formel" | "aufbau";

export class RechenblattFehler extends Error {
  constructor(
    message: string,
    readonly art: RechenFehlerArt,
    /** Namen der fehlenden Eingangsgroessen (nur bei art = "fehlende-groesse"). */
    readonly fehlend: string[] = [],
    /** id der Zeile, in der der Fehler auftrat. */
    readonly zeile: string | null = null,
  ) {
    super(message);
    this.name = "RechenblattFehler";
  }
}

export interface RechenErgebnisZeile {
  id: string;
  bezeichnung: string;
  format: RechenFormat;
  wert: number | string | boolean;
  /** Wert in der Schreibweise des Dokuments, z. B. "1.234,56 €". */
  anzeige: string;
  ausgeblendet: boolean;
}

const GESCHUETZT = String.fromCharCode(160); // geschuetztes Leerzeichen zwischen Zahl und Einheit
const RESERVIERT = new Set(["true", "false", "null", "undefined", "Math", "Number", "String", "Boolean", "Date", "JSON", "this", "typeof", "in", "__proto__", "constructor", "prototype"]);

// ---- Zahlen -----------------------------------------------------------------

/** Kaufmaennisch auf `stellen` Nachkommastellen runden (1,005 → 1,01; -1,005 → -1,01). */
export function kaufmaennischRunden(x: number, stellen: number): number {
  const betrag = Math.abs(x);
  if (betrag >= 1e15) return x;
  const gerundet = Number(`${Math.round(Number(`${betrag}e${stellen}`))}e-${stellen}`);
  if (!Number.isFinite(gerundet)) return x;
  return x < 0 && gerundet !== 0 ? -gerundet : gerundet;
}

/** Deutsche Schreibweise: Punkt als Tausendertrenner, Komma vor den Nachkommastellen. */
export function zahlDeutsch(x: number, mindestStellen: number, hoechstStellen: number): string {
  const gerundet = kaufmaennischRunden(x, hoechstStellen);
  const fest = Math.abs(gerundet).toFixed(hoechstStellen);
  const [ganz = "0", nachRoh = ""] = fest.split(".");
  let nach = nachRoh;
  while (nach.length > mindestStellen && nach.endsWith("0")) nach = nach.slice(0, -1);
  const mitPunkten = ganz.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${gerundet < 0 ? "-" : ""}${mitPunkten}${nach ? `,${nach}` : ""}`;
}

/** Wert einer Zeile in der Schreibweise des Dokuments. Prozent: 0,035 wird zu "3,5 %". */
export function wertFormatieren(wert: number | string | boolean, format: RechenFormat): string {
  if (format === "text") {
    if (typeof wert === "number") return zahlDeutsch(wert, 0, 2);
    if (typeof wert === "boolean") return wert ? "ja" : "nein";
    return wert;
  }
  const zahl = wert as number;
  if (format === "eur") return `${zahlDeutsch(zahl, 2, 2)}${GESCHUETZT}€`;
  if (format === "prozent") return `${zahlDeutsch(zahl * 100, 0, 2)}${GESCHUETZT}%`;
  return zahlDeutsch(zahl, 0, 2);
}

// ---- Pruefen (beim Speichern einer Vorlage) ---------------------------------

/** Formel ohne Rahmen: "{{ a * 2 }}" und "= a * 2" sind dasselbe wie "a * 2". */
function formelQuelle(formel: string): string {
  let f = formel.trim();
  const rahmen = /^\{\{([\s\S]*)\}\}$/.exec(f);
  if (rahmen) f = rahmen[1]!.trim();
  if (f.startsWith("=") && !f.startsWith("==")) f = f.slice(1).trim();
  return f;
}

/** Zeichenketten in der Formel ausblenden, damit die Namenspruefung nur Code sieht. */
function ohneZeichenketten(quelle: string): string {
  return quelle.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
}

function zeitabhaengig(quelle: string): boolean {
  return /\$now(?![\w$])|\$today(?![\w$])|(?<![\w$.])Date(?![\w$])/.test(ohneZeichenketten(quelle));
}

/**
 * Prueft den Aufbau eines Rechenblatts, ohne zu rechnen: Namen, doppelte Zeilen,
 * Schreibfehler in Formeln, Abhaengigkeit von der Uhrzeit. Leere Liste = in Ordnung.
 */
export function rechenblattPruefen(blatt: Rechenblatt): string[] {
  const probleme: string[] = [];
  const gesehen = new Set<string>();
  for (const z of blatt) {
    const wo = `Zeile „${z.bezeichnung || z.id}“`;
    if (!NAME_RE.test(z.id) || RESERVIERT.has(z.id)) probleme.push(`${wo}: Der Name „${z.id}“ ist nicht erlaubt. Erlaubt sind Buchstaben, Ziffern und Unterstriche, nicht mit einer Ziffer am Anfang.`);
    if (gesehen.has(z.id)) probleme.push(`${wo}: Der Name „${z.id}“ kommt doppelt vor.`);
    gesehen.add(z.id);
    const quelle = formelQuelle(z.formel);
    if (!quelle) {
      probleme.push(`${wo}: Die Formel ist leer.`);
      continue;
    }
    if (zeitabhaengig(quelle)) probleme.push(`${wo}: Die Formel hängt vom heutigen Datum ab. Gib das Datum als Eingangsgröße mit, damit die Rechnung nachvollziehbar bleibt.`);
    // Die Syntaxpruefung der Workflows liest Ausdruecke zwischen {{ und }}; eine Formel,
    // die selbst "}}" enthaelt, wuerde sie zerschneiden und faellt erst beim Rechnen auf.
    if (!quelle.includes("}}")) {
      for (const p of ausdrucksProbleme(`{{ ${quelle} }}`)) probleme.push(`${wo}: Die Formel lässt sich nicht lesen (${p}).`);
    }
  }
  return probleme;
}

// ---- Rechnen ----------------------------------------------------------------

class Fehlend extends Error {
  constructor(readonly groesse: string) {
    super(`fehlt: ${groesse}`);
  }
}

/** Zugriff ueber $json.name / $vars.name: ein fehlender Name ist ein Fehler, kein undefined. */
function strengesObjekt(werte: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(werte, {
    get(ziel, name, empfaenger) {
      if (typeof name !== "string" || name === "toJSON" || name === "then" || Object.prototype.hasOwnProperty.call(ziel, name)) return Reflect.get(ziel, name, empfaenger);
      throw new Fehlend(name);
    },
  });
}

function kontext(werte: Record<string, unknown>): ExpressionContext {
  const streng = strengesObjekt(werte);
  const ctx: ExpressionContext & { locals?: Record<string, unknown> } = {
    json: streng,
    itemIndex: 0,
    inputItems: [{ json: streng }],
    nodeOutput: () => undefined,
    pairedIndex: () => undefined,
    vars: streng,
    run: { index: 0, executionId: "rechenblatt", workflowName: "Rechenblatt", dryRun: false },
  };
  // Blosse Namen: Kopie ohne Prototyp, damit nur echte Eintraege als Namen gelten.
  ctx.locals = Object.assign(Object.create(null) as Record<string, unknown>, werte);
  return ctx;
}

/** Wertet eine Formel aus; ein fehlender Name kommt als `Fehlend` heraus. */
function formelRechnen(quelle: string, werte: Record<string, unknown>): unknown {
  try {
    return evaluate(quelle, kontext(werte));
  } catch (err) {
    if (err instanceof Fehlend) throw err;
    const text = err instanceof Error ? err.message : String(err);
    const unbekannt = /^Unbekannter Bezeichner: (.+)$/.exec(text);
    if (unbekannt) throw new Fehlend(unbekannt[1]!.trim());
    throw err;
  }
}

function eingabenLesen(blatt: Rechenblatt, eingaben: RechenEingaben): Record<string, unknown> {
  const ids = new Set(blatt.map((z) => z.id));
  const werte: Record<string, unknown> = {};
  for (const [name, roh] of Object.entries(eingaben ?? {})) {
    if (!NAME_RE.test(name) || RESERVIERT.has(name)) {
      throw new RechenblattFehler(`Der Name der Eingangsgröße „${name}“ ist nicht erlaubt. Erlaubt sind Buchstaben, Ziffern und Unterstriche, nicht mit einer Ziffer am Anfang.`, "aufbau");
    }
    if (ids.has(name)) throw new RechenblattFehler(`Die Eingangsgröße „${name}“ heißt wie eine berechnete Zeile. Bitte nur die Eingangsgrößen mitgeben.`, "aufbau");
    if (roh === null || roh === undefined) continue; // fehlt
    if (typeof roh === "number") {
      if (!Number.isFinite(roh)) throw new RechenblattFehler(`Die Eingangsgröße „${name}“ ist keine gültige Zahl.`, "aufbau");
      werte[name] = roh;
    } else if (typeof roh === "string") {
      const t = roh.trim();
      if (!t) continue; // leer = fehlt
      // Nur eindeutig geschriebene Zahlen werden zu Zahlen ("150", "1.5"); alles andere bleibt Text.
      werte[name] = t !== "" && String(Number(t)) === t ? Number(t) : roh;
    } else if (typeof roh === "boolean") {
      werte[name] = roh;
    } else {
      throw new RechenblattFehler(`Die Eingangsgröße „${name}“ muss eine Zahl, ein Text oder ja/nein sein.`, "aufbau");
    }
  }
  return werte;
}

/**
 * Sucht alle Eingangsgroessen, die dem Blatt mit diesen Eingaben fehlen. Dafuer wird
 * zur Probe mit Platzhaltern weitergerechnet; die Probe dient nur der Liste der Namen,
 * ihr Ergebnis wird verworfen.
 */
function fehlendeSuchen(blatt: Rechenblatt, start: Record<string, unknown>): string[] {
  const ids = new Set(blatt.map((z) => z.id));
  const fehlend: string[] = [];
  const probe: Record<string, unknown> = { ...start };
  for (const z of blatt) {
    const quelle = formelQuelle(z.formel);
    for (let versuch = 0; versuch < 50; versuch++) {
      try {
        const wert = formelRechnen(quelle, probe);
        probe[z.id] = typeof wert === "number" && Number.isFinite(wert) ? wert : 1;
        break;
      } catch (err) {
        if (!(err instanceof Fehlend) || ids.has(err.groesse)) {
          probe[z.id] = 1;
          break;
        }
        if (!fehlend.includes(err.groesse)) fehlend.push(err.groesse);
        probe[err.groesse] = 1;
      }
    }
    if (!(z.id in probe)) probe[z.id] = 1;
  }
  return fehlend;
}

/**
 * Eingangsgroessen, die ein Blatt braucht, in der Reihenfolge ihres ersten Auftretens.
 * Ermittelt durch Proberechnen; Namen, die nur in einem nicht durchlaufenen Zweig einer
 * Bedingung stehen, koennen fehlen. Gedacht als Hilfe beim Ausfuellen, nicht als Pruefung:
 * die verbindliche Pruefung macht `rechenblattWerte` beim Rechnen.
 */
export function rechenblattEingangsgroessen(blatt: Rechenblatt): string[] {
  if (rechenblattPruefen(blatt).length > 0) return [];
  return fehlendeSuchen(blatt, {});
}

/** Rechnet alle Zeilen in Reihenfolge. Wirft `RechenblattFehler`, statt einen Wert anzunehmen. */
export function rechenblattWerte(blatt: Rechenblatt, eingaben: RechenEingaben): RechenErgebnisZeile[] {
  const aufbau = rechenblattPruefen(blatt);
  if (aufbau.length > 0) throw new RechenblattFehler(aufbau.join(" "), "aufbau");
  const werte = eingabenLesen(blatt, eingaben);
  const ids = blatt.map((z) => z.id);
  const ergebnis: RechenErgebnisZeile[] = [];

  blatt.forEach((z: RechenblattZeile, index) => {
    const wo = `Zeile „${z.bezeichnung}“`;
    let wert: unknown;
    try {
      wert = formelRechnen(formelQuelle(z.formel), werte);
    } catch (err) {
      if (err instanceof Fehlend) {
        if (ids.indexOf(err.groesse) >= index) {
          throw new RechenblattFehler(
            err.groesse === z.id ? `${wo} verwendet sich selbst.` : `${wo} verwendet „${err.groesse}“, das erst weiter unten berechnet wird. Bitte die Reihenfolge der Zeilen ändern.`,
            "aufbau",
            [],
            z.id,
          );
        }
        const alle = fehlendeSuchen(blatt, werte);
        const namen = alle.includes(err.groesse) ? alle : [err.groesse, ...alle];
        throw new RechenblattFehler(
          namen.length === 1 ? `Für die Berechnung fehlt die Angabe „${namen[0]}“.` : `Für die Berechnung fehlen diese Angaben: ${namen.map((n) => `„${n}“`).join(", ")}.`,
          "fehlende-groesse",
          namen,
          z.id,
        );
      }
      throw new RechenblattFehler(`${wo} lässt sich nicht berechnen (${err instanceof Error ? err.message : String(err)}).`, "formel", [], z.id);
    }

    if (z.format === "text") {
      if (typeof wert !== "string" && typeof wert !== "boolean" && !(typeof wert === "number" && Number.isFinite(wert))) {
        throw new RechenblattFehler(`${wo} ergibt keinen Wert.`, "formel", [], z.id);
      }
    } else if (typeof wert !== "number" || !Number.isFinite(wert)) {
      const grund = typeof wert === "number" ? (Number.isNaN(wert) ? "eine Eingabe ist keine Zahl" : "geteilt durch null") : "das Ergebnis ist keine Zahl";
      throw new RechenblattFehler(`${wo} ergibt keine Zahl (${grund}).`, "formel", [], z.id);
    }
    const fertig = wert as number | string | boolean;
    werte[z.id] = fertig;
    ergebnis.push({ id: z.id, bezeichnung: z.bezeichnung, format: z.format, wert: fertig, anzeige: wertFormatieren(fertig, z.format), ausgeblendet: z.ausblenden === true });
  });
  return ergebnis;
}

/**
 * Rechnet das Blatt und liefert es als Tabellen-Baustein: je sichtbarer Zeile die
 * Bezeichnung und der formatierte Wert, die Werte rechtsbuendig.
 */
export function rechenblattAuswerten(blatt: Rechenblatt, eingaben: RechenEingaben, opts: { titel?: string | null; kopf?: [string, string] } = {}): TabellenBaustein {
  const zeilen = rechenblattWerte(blatt, eingaben)
    .filter((z) => !z.ausgeblendet)
    .map((z) => [z.bezeichnung, z.anzeige]);
  return {
    art: "tabelle",
    titel: opts.titel ?? null,
    ...(opts.kopf ? { kopf: [...opts.kopf] } : {}),
    zeilen,
    rechtsbuendig: [1],
  };
}

// Welche Felder ein Schritt liefert (Befund Patrick 2027-01-01: Ein Ablauf sollte nur Personen unter
// 60 nehmen, das Alter war da, aber niemand wusste beim Bauen, wie das Feld heisst).
//
// Drei Quellen, in dieser Reihenfolge:
//   1. ergebnisfelder.json: aus den Typen der eigenen Werkzeuge erzeugt (generate-ergebnisfelder.mjs)
//   2. Schema, das ein verbundener Dienst fuer sein Ergebnis mitliefert (MCP outputSchema)
//   3. Feldnamen aus echten Ergebnissen auf diesem Rechner (nur Namen, nie Werte), fuer Werkzeuge,
//      bei denen 1 und 2 nicht alles nennen
// Ergebnis ist die Sicht eines FOLGESCHRITTS auf $json, also nach der Aufteilung in Eintraege
// (runner-items.ts resultToItems).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { paths } from "../../core/platform";
import type { WorkflowErgebnisFelder } from "../../shared/workflow-types";
import ROH from "./ergebnisfelder.json";

interface RohFelder {
  kopf: Record<string, string>;
  listen?: Record<string, Record<string, string>>;
  immer?: string[];
  offen?: boolean;
  listenOffen?: string[];
}
const WERKZEUGE = ((ROH as { default?: unknown }).default ?? ROH) as Record<string, RohFelder>;

/** Bekannte Listen-Schluessel, unter denen Tools ihre Zeilen liefern. */
export const OUTPUT_LIST_KEYS = ["items", "rows", "candidates", "companies", "contacts", "results", "records", "entries", "matches", "ergebnisse", "kandidaten", "firmen", "personen", "messages", "alerts", "deals", "owners", "associations", "jeTag", "hits"];

/**
 * Werkzeuge, deren Ergebnis EINE Sache beschreibt; Listen darin (Belege, Anhaenge, Auswahl) sind
 * Beiwerk und werden nie in Eintraege aufgeteilt. Sonst wurde aus einer gefundenen Person ein
 * Eintrag je Beleg, und ohne Beleg fiel sie ganz heraus. Mit outputPath geht die Liste weiterhin.
 */
const EIN_EINTRAG = new Set(["person_recherche", "mail_get_message", "mail_entwurf_ablegen", "person_email_setzen", "buying_center_setzen", "buying_center_person_aufnehmen", "strecke_stufe_beginnen"]);
export const istEinEintrag = (werkzeug: string): boolean => EIN_EINTRAG.has(werkzeug);

// ---- Beobachtete Feldnamen ---------------------------------------------------

const NAME_RE = /^[A-Za-zÄÖÜäöüß_][\wÄÖÜäöüß-]{0,40}$/;
/** Schluessel, die selbst Daten sind (Firmenkennungen, lange Kennungen), sind keine Feldnamen. */
const DATEN_RE = /_HR[AB]_|\d{4}|[0-9a-f]{12,}/i;
const HOECHSTENS = 80;
let beobachtet: Record<string, string[]> | null = null;
let datei: string | null = null;

/** Nur fuer Tests: anderer Ablageort. */
export function setzeBeobachtungsDatei(pfad: string | null): void {
  datei = pfad;
  beobachtet = null;
}

function ladeBeobachtet(): Record<string, string[]> {
  if (beobachtet) return beobachtet;
  beobachtet = {};
  try {
    datei ??= join(paths().get("userData"), "workflows", "ergebnisfelder-beobachtet.json");
    if (existsSync(datei)) {
      const roh: unknown = JSON.parse(readFileSync(datei, "utf8"));
      if (roh && typeof roh === "object" && !Array.isArray(roh))
        for (const [k, v] of Object.entries(roh)) if (Array.isArray(v)) beobachtet[k] = v.filter((x): x is string => typeof x === "string").slice(0, HOECHSTENS);
    }
  } catch {
    beobachtet = {};
  }
  return beobachtet;
}

function feldNamen(json: Record<string, unknown>): string[] {
  const aus: string[] = [];
  const lauf = (o: Record<string, unknown>, vor: string, tiefe: number): void => {
    for (const [k, v] of Object.entries(o)) {
      if (!NAME_RE.test(k) || DATEN_RE.test(k)) continue;
      aus.push(vor + k);
      // Verbundene Dienste legen ihre Daten unter `strukturiert` bzw. `ergebnis` ab: dort hineinsehen.
      if (tiefe > 0 && (vor || k === "strukturiert" || k === "ergebnis")) {
        const kind = Array.isArray(v) ? v.find((x) => x && typeof x === "object" && !Array.isArray(x)) : v;
        if (kind && typeof kind === "object" && !Array.isArray(kind)) lauf(kind as Record<string, unknown>, `${vor}${k}${Array.isArray(v) ? "[]" : ""}.`, tiefe - 1);
      }
    }
  };
  lauf(json, "", 2);
  return aus;
}

/** Feldnamen eines echten Ergebnisses merken, wenn das Werkzeug sie nicht schon vollstaendig nennt. */
export function merkeErgebnisFelder(werkzeug: string, eintraege: ReadonlyArray<{ json: Record<string, unknown> }>): void {
  const roh = WERKZEUGE[werkzeug];
  if (roh && !roh.offen && !roh.listenOffen) return;
  const alle = ladeBeobachtet();
  const bekannt = new Set(alle[werkzeug] ?? []);
  const vorher = bekannt.size;
  for (const e of eintraege.slice(0, 20)) {
    if (!e.json || e.json.dryRun === true || typeof e.json.error === "string") continue;
    for (const f of feldNamen(e.json)) if (bekannt.size < HOECHSTENS) bekannt.add(f);
  }
  if (bekannt.size === vorher) return;
  alle[werkzeug] = [...bekannt].sort();
  try {
    if (!datei) return;
    mkdirSync(dirname(datei), { recursive: true });
    writeFileSync(datei, JSON.stringify(alle, null, 1));
  } catch {
    /* Merkhilfe: ohne sie geht es auch */
  }
}

// ---- Felder je Werkzeug --------------------------------------------------------

const JSON_ART: Record<string, string> = { string: "text", number: "zahl", integer: "zahl", boolean: "ja/nein", array: "liste", object: "objekt", null: "null" };

/** Felder aus einem JSON-Schema (Ergebnis-Schema eines Dienstes, Ausgabe eines KI-Schritts). */
export function felderAusSchema(schema: unknown, vor = "", tiefe = 2): Record<string, string> {
  const aus: Record<string, string> = {};
  const props = schema && typeof schema === "object" ? (schema as { properties?: unknown }).properties : null;
  if (!props || typeof props !== "object") return aus;
  for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
    const t = v && typeof v === "object" ? (v as { type?: unknown }).type : undefined;
    aus[vor + k] = (Array.isArray(t) ? t : [t]).map((x) => JSON_ART[String(x)] ?? "unbekannt").join("|");
    if (tiefe > 1 && v && typeof v === "object") {
      if (t === "array") Object.assign(aus, felderAusSchema((v as { items?: unknown }).items, `${vor}${k}[].`, tiefe - 1));
      else if (t === "object") Object.assign(aus, felderAusSchema(v, `${vor}${k}.`, tiefe - 1));
    }
  }
  return aus;
}

/**
 * Felder, die ein Folgeschritt nach diesem Werkzeug in $json findet. `vollstaendig` = die Liste ist
 * abschliessend; nur dann laesst sich sagen, dass es ein Feld NICHT gibt. null = nichts bekannt.
 */
export function ergebnisFelder(werkzeug: string, opt: { outputPath?: string; schema?: unknown } = {}): WorkflowErgebnisFelder | null {
  const roh = WERKZEUGE[werkzeug];
  const gesehen = Object.fromEntries((ladeBeobachtet()[werkzeug] ?? []).map((f) => [f, "gesehen"]));
  if (!roh) {
    const ausSchema = felderAusSchema(opt.schema, "strukturiert.");
    const felder = { ...gesehen, ...(Object.keys(ausSchema).length > 0 ? { dienst: "text", werkzeug: "text", text: "text", strukturiert: "objekt", ...ausSchema } : {}) };
    return Object.keys(felder).length > 0 ? { liste: null, felder, vollstaendig: false } : null;
  }
  const listen = roh.listen ?? {};
  const offenListe = new Set(roh.listenOffen ?? []);
  const ausListe = (k: string): WorkflowErgebnisFelder => ({ liste: k || null, felder: { ...gesehen, ...listen[k]! }, vollstaendig: !offenListe.has(k) });
  if (opt.outputPath) {
    if (listen[opt.outputPath]) return ausListe(opt.outputPath);
    return { liste: opt.outputPath, felder: gesehen, vollstaendig: false };
  }
  if (istEinEintrag(werkzeug)) return { liste: null, felder: { ...gesehen, ...roh.kopf }, vollstaendig: !roh.offen };
  if (listen[""]) return ausListe("");
  const sicher = new Set(roh.immer ?? []);
  const schluessel = OUTPUT_LIST_KEYS.find((k) => listen[k]);
  if (schluessel && sicher.has(schluessel) && !roh.offen) return ausListe(schluessel);
  const namen = Object.keys(listen);
  // Mehrere Listen in jedem Ergebnis, keine davon mit bekanntem Schluessel: bleibt EIN Eintrag.
  if (namen.length === 0 || (!schluessel && sicher.size > 1)) return { liste: null, felder: { ...gesehen, ...roh.kopf }, vollstaendig: !roh.offen };
  // Sonst kommt je nach Ergebnis der Kopf oder die Liste an.
  const moeglich = schluessel ? [schluessel] : namen;
  return { liste: null, felder: { ...gesehen, ...Object.assign({}, ...moeglich.map((k) => listen[k]!)), ...roh.kopf }, vollstaendig: false };
}

/** Kurzfassung fuer den Katalog im Chat. */
export function ergebnisText(f: WorkflowErgebnisFelder | null): string {
  if (!f) return "Noch unbekannt (verbundener Dienst ohne Angabe zum Ergebnis). Mit einem Trockenlauf nachsehen, statt Feldnamen zu raten.";
  const felder = Object.entries(f.felder).map(([k, v]) => (v === "gesehen" ? k : `${k}: ${v}`)).join(", ");
  return `${f.liste ? `Ein Eintrag je Zeile aus ${f.liste}` : "Ein Eintrag"}: ${felder || "ohne benannte Felder"}${f.vollstaendig ? "" : " (Liste evtl. unvollstaendig, im Trockenlauf pruefen)"}`;
}

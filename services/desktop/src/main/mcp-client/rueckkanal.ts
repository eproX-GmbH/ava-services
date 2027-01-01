// Rueckkanal eines verbundenen Dienstes selbst einrichten: AVA legt die Empfangsadresse am
// Gateway an, traegt sie ueber die Webhook-Funktion des Dienstes ein und prueft mit einer
// Probe, ob etwas ankommt (Joyce 2027-01-01).
//
// Die Adresse enthaelt ein Geheimnis: Wer sie kennt, kann Ereignisse einschleusen. Sie geht
// deshalb nur vom Gateway zum Dienst und erscheint nie im Modell, im Chat oder im Protokoll.
//
// Kein Dienst ist hier fest verdrahtet: Die passenden Funktionen werden an Name und Feldern
// erkannt. Was sich nicht erkennen laesst (Pflichtfelder, Ereignisnamen), fuellt das Modell
// nach der Beschreibung des Dienstes, nie die Adresse.

import type { McpWerkzeugBeschreibung } from "./client";

// ---- Adresse verbergen ---------------------------------------------------------------

const TRENNER = String.raw`(?:\\?\/|%2F)`;
const ADRESSE_RE = new RegExp(`(${TRENNER}v1${TRENNER}webhooks${TRENNER}ereignis${TRENNER})[A-Za-z0-9_-]{8,}`, "gi");
const VERBORGEN_RE = new RegExp(`${TRENNER}v1${TRENNER}webhooks${TRENNER}ereignis${TRENNER}•`, "i");

/** Ersetzt das Geheimnis jeder Empfangsadresse im Text. */
export function verbergeAdresse(text: string): string {
  return text.replace(ADRESSE_RE, "$1•••");
}

/** Wie verbergeAdresse, fuer beliebige Ergebnisse (Objekte und Listen). */
export function verbergeAdresseIn<T>(wert: T): T {
  if (typeof wert === "string") return verbergeAdresse(wert) as unknown as T;
  if (Array.isArray(wert)) return wert.map((v) => verbergeAdresseIn(v)) as unknown as T;
  if (wert && typeof wert === "object") return Object.fromEntries(Object.entries(wert as Record<string, unknown>).map(([k, v]) => [k, verbergeAdresseIn(v)])) as unknown as T;
  return wert;
}

/** true, wenn jemand die verborgene Adresse in einen Aufruf kopiert hat (der Eintrag waere danach kaputt). */
export function enthaeltVerborgeneAdresse(args: unknown): boolean {
  return VERBORGEN_RE.test(JSON.stringify(args ?? null));
}

// ---- Funktionen des Dienstes erkennen --------------------------------------------------

type Objekt = Record<string, unknown>;
const objekt = (v: unknown): Objekt | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Objekt) : null);

/** createWebhook, webhook-create, WEBHOOK_CREATE → create_webhook bzw. webhook_create. */
function einheitlich(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/web_hook/g, "webhook").replace(/^_+|_+$/g, "");
}

const HOOK = /^(webhooks?|hooks?|callbacks?)$/;
const ANLEGEN = /^(create|add|register|subscribe|new|insert|setup)$/;
const AUFLISTEN = /^(list|all|search|index)$/;
const TESTEN = /^(test|ping|probe)$/;
const LOESCHEN = /^(delete|remove|unsubscribe|unregister|destroy)$/;
const ANDERES = /^(executions?|deliver(y|ies)|logs?|metrics?|events?|history|attempts?|secrets?|stats?)$/;

function felder(schema: unknown): Record<string, Objekt> {
  const p = objekt(objekt(schema)?.["properties"]);
  return p ? Object.fromEntries(Object.entries(p).map(([k, v]) => [k, objekt(v) ?? {}])) : {};
}
function pflicht(schema: unknown): string[] {
  const r = objekt(schema)?.["required"];
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : [];
}
function istText(feld: Objekt): boolean {
  const t = feld["type"];
  return t === undefined || t === "string" || (Array.isArray(t) && t.includes("string"));
}

/** Feld fuer die Zieladresse, auch eine oder zwei Ebenen tiefer ({ webhook: { url } }). */
export function adressFeld(schema: unknown, tiefe = 0): string[] | null {
  const f = felder(schema);
  const namen = Object.keys(f).filter((k) => istText(f[k]!));
  const treffer =
    namen.find((k) => einheitlich(k) === "url") ??
    namen.find((k) => /^(webhook|hook|target|callback|destination|endpoint|delivery|payload|notification|post)_(url|uri)$/.test(einheitlich(k))) ??
    namen.find((k) => /^(endpoint|uri|callback|destination)$/.test(einheitlich(k)));
  if (treffer) return [treffer];
  if (tiefe >= 2) return null;
  for (const [k, v] of Object.entries(f)) {
    const innen = adressFeld(v, tiefe + 1);
    if (innen) return [k, ...innen];
  }
  return null;
}

export interface RueckkanalFunktionen {
  anlegen: { werkzeug: McpWerkzeugBeschreibung; adresse: string[] } | null;
  auflisten: McpWerkzeugBeschreibung | null;
  testen: McpWerkzeugBeschreibung | null;
  loeschen: McpWerkzeugBeschreibung | null;
}

/** Sucht unter den Funktionen eines Dienstes die fuer Webhooks. `funktion` = vom Modell ausdruecklich benannt. */
export function findeFunktionen(beschreibungen: readonly McpWerkzeugBeschreibung[], funktion?: string): RueckkanalFunktionen {
  const kandidaten = beschreibungen
    .map((w) => ({ w, teile: einheitlich(w.name).split("_") }))
    .filter((x) => x.teile.some((t) => HOOK.test(t)))
    // Der kuerzeste Name ist die Grundfunktion (webhook_create vor webhook_create_from_template).
    .sort((a, b) => a.teile.length - b.teile.length);
  const erste = (verb: RegExp): McpWerkzeugBeschreibung | null => kandidaten.find((x) => x.teile.some((t) => verb.test(t)) && !x.teile.some((t) => ANDERES.test(t)))?.w ?? null;
  const benannt = funktion ? beschreibungen.find((w) => w.name === funktion || einheitlich(w.name) === einheitlich(funktion)) : undefined;
  const zumAnlegen = benannt ? [benannt] : kandidaten.filter((x) => x.teile.some((t) => ANLEGEN.test(t)) && !x.teile.some((t) => ANDERES.test(t) || TESTEN.test(t))).map((x) => x.w);
  const anlegen = zumAnlegen.map((werkzeug) => ({ werkzeug, adresse: adressFeld(werkzeug.inputSchema) })).find((x): x is { werkzeug: McpWerkzeugBeschreibung; adresse: string[] } => x.adresse !== null) ?? null;
  const auflisten = erste(AUFLISTEN) ?? kandidaten.find((x) => x.teile.includes("get") && x.teile.some((t) => /^(webhooks|hooks|callbacks)$/.test(t)) && !x.teile.some((t) => ANDERES.test(t)))?.w ?? null;
  return { anlegen, auflisten, testen: erste(TESTEN), loeschen: erste(LOESCHEN) };
}

// ---- Eintrag beim Dienst ----------------------------------------------------------------

const KENNUNG = ["id", "_id", "uuid", "webhookId", "webhook_id", "webhookID", "hookId", "hook_id", "subscriptionId", "subscription_id"];
const kennungVon = (o: Objekt): string | number | null => {
  for (const k of KENNUNG) {
    const v = o[k];
    if ((typeof v === "string" && v.trim()) || typeof v === "number") return v as string | number;
  }
  return null;
};

export interface Eintrag {
  id: string | number | null;
  daten: Objekt;
}

/** Antwort eines Dienstes als Daten: strukturiert oder als JSON im Text. */
export function antwortDaten(r: { text: string; strukturiert: unknown }): unknown {
  if (r.strukturiert && typeof r.strukturiert === "object") return r.strukturiert;
  try {
    return JSON.parse(r.text) as unknown;
  } catch {
    return null;
  }
}

/** Den Eintrag mit genau unserer Adresse finden; die Kennung kann eine Ebene hoeher stehen ({ id, attributes: { url } }). */
export function findeEintrag(daten: unknown, adresse: string): Eintrag | null {
  const suche = (v: unknown, oben: Objekt[]): Eintrag | null => {
    if (Array.isArray(v)) {
      for (const x of v) {
        const t = suche(x, oben);
        if (t) return t;
      }
      return null;
    }
    const o = objekt(v);
    if (!o) return null;
    if (Object.values(o).some((x) => x === adresse)) {
      const traeger = [o, ...[...oben].reverse().slice(0, 2)];
      return { id: traeger.map(kennungVon).find((k) => k !== null) ?? null, daten: o };
    }
    for (const x of Object.values(o)) {
      const t = suche(x, [...oben, o]);
      if (t) return t;
    }
    return null;
  };
  return suche(daten, []);
}

/** Kennung des eben angelegten Eintrags, auch wenn die Antwort die Adresse nicht wiederholt. */
export function neueKennungAus(daten: unknown, adresse: string): string | number | null {
  const e = findeEintrag(daten, adresse);
  if (e?.id != null) return e.id;
  let o = objekt(daten);
  for (let i = 0; i < 3 && o; i++) {
    const k = kennungVon(o);
    if (k !== null) return k;
    o = ["item", "webhook", "data", "result", "subscription", "hook"].map((n) => objekt(o![n])).find((x) => x !== null) ?? null;
  }
  return null;
}

// ---- Argumente ------------------------------------------------------------------------

const EREIGNIS_FELD = /^(subscribed_)?(events?|event_types?|event_names?|topics?|triggers?)$/;

function ereignisListe(feld: Objekt): string[] | null {
  const e = feld["enum"] ?? objekt(feld["items"])?.["enum"];
  return Array.isArray(e) && e.every((x) => typeof x === "string") ? (e as string[]) : null;
}

export type Anlage =
  | { ok: true; args: Objekt; ereignisse: string[] }
  /** Dem Modell fehlt noch etwas: was, und welche Werte der Dienst kennt. */
  | { ok: false; fehlt: string[]; grund: string; erlaubteEreignisse?: string[] };

/**
 * Argumente fuer das Anlegen: Angaben des Modells, dazu Name und Ereignisse, zuletzt die Adresse.
 * Ohne `adresse` bleibt das Feld leer (Vorschau fuer die Rueckfrage).
 */
export function baueAnlage(
  f: NonNullable<RueckkanalFunktionen["anlegen"]>,
  e: { angaben?: Objekt; ereignisse?: string[]; vorgabe?: string[]; adresse?: string },
): Anlage {
  const args = structuredClone(e.angaben ?? {}) as Objekt;
  // Das Objekt, in dem die Adresse steht; dort liegen auch Name und Ereignisse.
  let schema: unknown = f.werkzeug.inputSchema;
  let ort = args;
  for (const teil of f.adresse.slice(0, -1)) {
    schema = felder(schema)[teil];
    ort[teil] = { ...(objekt(ort[teil]) ?? {}) };
    ort = ort[teil] as Objekt;
  }
  const adressName = f.adresse[f.adresse.length - 1]!;
  // Eine vom Modell genannte Adresse gilt nie.
  delete ort[adressName];
  const bekannt = felder(schema);
  const noetig = pflicht(schema);

  let ereignisse: string[] = [];
  const feldName = Object.keys(bekannt).find((k) => EREIGNIS_FELD.test(einheitlich(k)));
  if (feldName) {
    const feld = bekannt[feldName]!;
    const erlaubt = ereignisListe(feld);
    const alsListe = feld["type"] === "array" || (Array.isArray(feld["type"]) && feld["type"].includes("array"));
    const nurText = !alsListe || ereignisFeldNimmtText(feld);
    if (ort[feldName] === undefined && nurText) {
      const gewuenscht = e.ereignisse?.length ? e.ereignisse : (e.vorgabe ?? []).filter((x) => !erlaubt || erlaubt.includes(x));
      if (gewuenscht.length > 0) ort[feldName] = alsListe ? [...new Set(gewuenscht)] : gewuenscht.length === 1 ? gewuenscht[0] : gewuenscht.join(",");
    }
    const wert = ort[feldName];
    ereignisse = Array.isArray(wert) ? wert.filter((x): x is string => typeof x === "string") : typeof wert === "string" ? wert.split(",").map((x) => x.trim()) : [];
    const falsch = erlaubt ? ereignisse.filter((x) => !erlaubt.includes(x)) : [];
    if (falsch.length > 0) return { ok: false, fehlt: [feldName], grund: `Diese Ereignisse kennt der Dienst nicht: ${falsch.join(", ")}.`, erlaubteEreignisse: erlaubt! };
    if (wert === undefined && noetig.includes(feldName)) {
      return { ok: false, fehlt: [feldName], grund: "Der Dienst will wissen, welche Ereignisse er melden soll.", ...(erlaubt ? { erlaubteEreignisse: erlaubt } : {}) };
    }
  }

  for (const k of Object.keys(bekannt)) {
    if (ort[k] === undefined && /^(name|title|label|display_name)$/.test(einheitlich(k)) && istText(bekannt[k]!)) ort[k] = "AVA";
  }
  const offen = [
    ...noetig.filter((k) => k !== adressName && ort[k] === undefined && bekannt[k]?.["default"] === undefined),
    ...(ort === args ? [] : pflicht(f.werkzeug.inputSchema).filter((k) => args[k] === undefined)),
  ];
  if (offen.length > 0) return { ok: false, fehlt: offen, grund: "Der Dienst verlangt weitere Angaben." };
  if (e.adresse) ort[adressName] = e.adresse;
  return { ok: true, args, ereignisse };
}

function ereignisFeldNimmtText(feld: Objekt): boolean {
  const t = objekt(feld["items"])?.["type"];
  return t === undefined || t === "string";
}

/** Argumente fuer Testen und Loeschen: die Kennung, beim Testen auch ein Ereignis. null = nicht moeglich. */
export function argsMitKennung(w: McpWerkzeugBeschreibung, id: string | number, ereignis?: string): Objekt | null {
  const f = felder(w.inputSchema);
  const namen = Object.keys(f);
  const idFeld = namen.find((k) => /^(webhook|hook|callback|subscription)_(id|uuid)$/.test(einheitlich(k))) ?? namen.find((k) => /^(id|uuid)$/.test(einheitlich(k)));
  if (!idFeld) return null;
  const zahl = f[idFeld]!["type"] === "integer" || f[idFeld]!["type"] === "number";
  const args: Objekt = { [idFeld]: zahl ? Number(id) : String(id) };
  for (const k of pflicht(w.inputSchema)) {
    if (args[k] !== undefined) continue;
    if (ereignis && EREIGNIS_FELD.test(einheitlich(k))) args[k] = f[k]?.["type"] === "array" ? [ereignis] : ereignis;
    else return null;
  }
  return args;
}

/** Argumente fuer die Liste; null, wenn der Dienst dafuer Angaben verlangt. */
export function argsListe(w: McpWerkzeugBeschreibung): Objekt | null {
  if (pflicht(w.inputSchema).length > 0) return null;
  const f = felder(w.inputSchema);
  const k = Object.keys(f).find((x) => /^(limit|page_size|per_page)$/.test(einheitlich(x)));
  if (!k) return {};
  const max = f[k]!["maximum"];
  return { [k]: Math.min(100, typeof max === "number" ? max : 100) };
}

/** Meldet die Antwort auf eine Probe selbst einen Fehlschlag? Liefert den Grund. */
export function probeFehler(daten: unknown): string | null {
  const o = objekt(daten);
  if (!o) return null;
  const kern = objekt(o["result"]) ?? objekt(o["data"]) ?? o;
  if (kern["success"] !== false && kern["ok"] !== false) return null;
  const teile = [kern["errorMessage"], kern["error"], kern["message"]].filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  const status = kern["statusCode"] ?? kern["status"];
  return verbergeAdresse(teile[0] ?? (status ? `Status ${String(status)}` : "ohne Begründung")).slice(0, 300);
}

// Dienste ohne eigene Werkzeugschnittstelle (docs/PLAN_KONTAKTSTRECKE.md, KS7):
// Aufrufe einer REST-Vorlage (shared/dienst-vorlagen.ts) ausfuehren. Kein Code je
// Dienst: die Vorlage beschreibt Pfad, Felder und Antwort als Daten, hier steht
// nur die allgemeine Mechanik.
//
// Grenzen, die fuer jede Vorlage gelten:
//   - Aufrufe gehen nur an die Basisadresse der Vorlage (https), nie woandershin;
//     Umleitungen werden nicht verfolgt.
//   - Zeitlimit je Aufruf, Groessenlimit der Antwort.
//   - Fehlertexte enthalten nie Zugangsdaten.

import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import * as yup from "yup";
import { REST_WIRKUNGEN, WERKZEUG_ROLLEN_ARTEN, type DienstVorlage, type RestAnfrage, type RestAufruf, type RestParameter, type RestTest, vorlagenAdressen } from "../../shared/dienst-vorlagen";
import type { McpGeheimnisse } from "./store";

export const REST_ZEITLIMIT_MS = 30_000;
export const REST_MAX_ANTWORT_BYTES = 1_000_000;
export const REST_MAX_DATEI_BYTES = 20 * 1024 * 1024;

/** Parameter, die jedes Versand-Werkzeug zusaetzlich traegt (gehen an den Vorgangsschutz, nie an den Dienst). */
export const VERSAND_PARAMETER = ["vorgangsSchluessel", "leadId", "companyId"] as const;

/**
 * eingabe        Argumente oder Datei passen nicht; nichts wurde gesendet
 * nicht_gesendet der Dienst war nicht erreichbar; nichts wurde gesendet
 * abgelehnt      der Dienst hat geantwortet und den Aufruf abgelehnt (4xx)
 * ungewiss       Zeitueberschreitung, Abbruch unterwegs, 3xx, 5xx: Ausgang offen
 * antwort        der Dienst hat angenommen (2xx), die Antwort ist nicht verwertbar
 */
export type RestFehlerArt = "eingabe" | "nicht_gesendet" | "abgelehnt" | "ungewiss" | "antwort";

export class RestFehler extends Error {
  constructor(
    message: string,
    readonly art: RestFehlerArt,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "RestFehler";
  }

  /** Zugang abgelehnt oder abgelaufen (401/403). */
  get zugang(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

const LOKAL_RE = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const NAME_RE = /^[a-z][a-z0-9_]{1,40}$/;
const PFAD_RE = /^\/[A-Za-z0-9_\-.~/{}]*$/;
const PLATZHALTER_RE = /\{([^{}]*)\}/g;
const FELD_RE = /^[A-Za-z0-9_\-[\]]+(\.[A-Za-z0-9_\-[\]]+)*$/;
const KOPFZEILE_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const VERBOTENE_KOPFZEILEN = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection", "cookie", "accept", "user-agent", "origin", "referer"]);
const GESPERRTE_SCHLUESSEL = new Set(["__proto__", "prototype", "constructor"]);

// ---- Vorlage pruefen ---------------------------------------------------------------

/**
 * Basisadresse der Vorlage. Nur https; http auf dem eigenen Rechner nur mit dem
 * Testschalter (scripts/test-dienst-rest.mts).
 */
export function basisadresse(v: DienstVorlage, lokalErlaubt = false, adresse = v.url): URL {
  let u: URL;
  try {
    u = new URL(adresse);
  } catch {
    throw new RestFehler(`Vorlage ${v.name}: Die Basisadresse ist keine gültige Internetadresse.`, "eingabe");
  }
  const lokal = lokalErlaubt && u.protocol === "http:" && LOKAL_RE.test(u.hostname);
  if (u.protocol !== "https:" && !lokal) throw new RestFehler(`Vorlage ${v.name}: Die Basisadresse muss mit https beginnen.`, "eingabe");
  if (u.username || u.password || u.search || u.hash) throw new RestFehler(`Vorlage ${v.name}: Die Basisadresse darf weder Zugangsdaten noch Abfrage enthalten.`, "eingabe");
  return u;
}

function pfadProbleme(pfad: string, wo: string): string[] {
  const p: string[] = [];
  if (!PFAD_RE.test(pfad)) p.push(`${wo}: Pfad muss mit / beginnen und darf nur Buchstaben, Ziffern, - _ . ~ / und Platzhalter enthalten`);
  if (pfad.includes("//")) p.push(`${wo}: Pfad enthält //`);
  if (pfad.split("/").some((s) => s === "." || s === "..")) p.push(`${wo}: Pfad enthält . oder ..`);
  return p;
}

function platzhalter(pfad: string): string[] {
  return [...pfad.matchAll(PLATZHALTER_RE)].map((m) => m[1] ?? "");
}

/** Prueft eine Vorlage, bevor aus ihr Werkzeuge werden. Leere Liste = in Ordnung. */
export function pruefeRestVorlage(v: DienstVorlage, opts: { lokalErlaubt?: boolean } = {}): string[] {
  const p: string[] = [];
  const rest = v.rest;
  if (!rest) return [`${v.name}: keine REST-Beschreibung`];
  try {
    for (const adresse of vorlagenAdressen(v)) basisadresse(v, opts.lokalErlaubt === true, adresse);
  } catch (err) {
    p.push(err instanceof Error ? err.message : String(err));
  }
  if (v.zugang !== "zugangscode" && v.zugang !== "kopfzeilen" && v.zugang !== "anmeldung") p.push(`${v.name}: Zugang muss zugangscode, kopfzeilen oder anmeldung sein`);
  if (v.zugang === "kopfzeilen") {
    if (!v.kopfzeilen || v.kopfzeilen.length === 0) p.push(`${v.name}: Zugang über Kopfzeilen braucht mindestens eine Kopfzeile`);
    for (const k of v.kopfzeilen ?? []) {
      if (!KOPFZEILE_RE.test(k.name) || VERBOTENE_KOPFZEILEN.has(k.name.toLowerCase())) p.push(`${v.name}: Kopfzeile „${k.name}“ ist nicht erlaubt`);
    }
  }
  if (rest.test) {
    if (rest.test.methode !== "GET") p.push(`${v.name}: Der Verbindungstest muss ein Lesezugriff (GET) sein`);
    p.push(...pfadProbleme(rest.test.pfad, `${v.name}, Verbindungstest`));
    if (platzhalter(rest.test.pfad).length > 0) p.push(`${v.name}: Der Verbindungstest darf keine Platzhalter haben`);
  }
  const namen = new Set<string>();
  for (const a of rest.aufrufe) {
    const wo = `${v.name}, ${a.name}`;
    if (!NAME_RE.test(a.name)) p.push(`${wo}: Name nur aus Kleinbuchstaben, Ziffern und Unterstrich`);
    if (namen.has(a.name)) p.push(`${wo}: Name doppelt`);
    namen.add(a.name);
    if (!a.titel.trim() || !a.beschreibung.trim()) p.push(`${wo}: Titel und Beschreibung fehlen`);
    if (!REST_WIRKUNGEN.includes(a.wirkung)) p.push(`${wo}: unbekannte Wirkungsklasse`);
    if (a.rolle && !WERKZEUG_ROLLEN_ARTEN.includes(a.rolle)) p.push(`${wo}: unbekannte Rolle`);
    const felder = Object.keys(a.parameter.properties);
    if (felder.some((f) => GESPERRTE_SCHLUESSEL.has(f) || !/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(f))) p.push(`${wo}: Parameternamen nur aus Buchstaben, Ziffern und Unterstrich`);
    for (const r of a.parameter.required ?? []) if (!felder.includes(r)) p.push(`${wo}: Pflichtfeld „${r}“ ist kein Parameter`);
    if (a.wirkung === "versand") {
      if (!a.versand) p.push(`${wo}: Versand braucht die Angaben zu Kanal, Gegenstand und Empfänger`);
      else {
        if (!/^[a-z0-9_-]{2,40}$/.test(a.versand.kanal)) p.push(`${wo}: Kanal nur aus Kleinbuchstaben, Ziffern, - und _`);
        if (!a.versand.gegenstand.trim()) p.push(`${wo}: Gegenstand fehlt`);
        if (a.versand.empfaenger.flat().length === 0) p.push(`${wo}: Empfänger-Parameter fehlen`);
        for (const e of a.versand.empfaenger.flat()) if (!felder.includes(e)) p.push(`${wo}: Empfänger-Parameter „${e}“ ist kein Parameter`);
      }
      for (const z of VERSAND_PARAMETER) if (felder.includes(z)) p.push(`${wo}: „${z}“ ist für den Vorgangsschutz reserviert`);
    } else if (a.versand) p.push(`${wo}: Versand-Angaben nur bei Wirkungsklasse versand`);
    const q = a.anfrage;
    if (!q) continue;
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(q.methode)) p.push(`${wo}: unbekannte Methode`);
    if (a.wirkung === "lesen" && q.methode !== "GET" && q.methode !== "POST") p.push(`${wo}: Lesen nur mit GET oder POST`);
    if (a.wirkung === "versand" && q.methode === "GET") p.push(`${wo}: Versand nicht mit GET`);
    p.push(...pfadProbleme(q.pfad, wo));
    const ziele = Object.entries(q.abbildung);
    for (const [param, ziel] of ziele) {
      if (!felder.includes(param)) p.push(`${wo}: Abbildung nennt „${param}“, das kein Parameter ist`);
      const feld = ziel.feld ?? param;
      if (ziel.nach === "rumpf" ? !FELD_RE.test(feld) || feld.split(".").some((s) => GESPERRTE_SCHLUESSEL.has(s)) : !/^[A-Za-z0-9_\-[\].]+$/.test(feld)) p.push(`${wo}: Feldname „${feld}“ ist nicht erlaubt`);
    }
    const imPfad = platzhalter(q.pfad);
    const pfadZiele = ziele.filter(([, z]) => z.nach === "pfad").map(([param, z]) => ({ param, feld: z.feld ?? param }));
    for (const ph of imPfad) {
      const z = pfadZiele.find((x) => x.feld === ph);
      if (!z) p.push(`${wo}: Platzhalter {${ph}} hat keinen Parameter`);
      else if (!(a.parameter.required ?? []).includes(z.param)) p.push(`${wo}: Parameter „${z.param}“ steht im Pfad und muss Pflicht sein`);
    }
    for (const z of pfadZiele) if (!imPfad.includes(z.feld)) p.push(`${wo}: Parameter „${z.param}“ zeigt auf den Pfad, dort fehlt {${z.feld}}`);
    const arten = new Set(ziele.map(([, z]) => z.nach));
    const mitRumpf = arten.has("rumpf") || Boolean(q.fest?.rumpf);
    const mitUpload = arten.has("datei") || arten.has("formular") || Boolean(q.fest?.formular);
    if (mitRumpf && mitUpload) p.push(`${wo}: JSON-Rumpf und Datei-Upload lassen sich nicht mischen`);
    if ((q.methode === "GET" || q.methode === "DELETE") && (mitRumpf || mitUpload)) p.push(`${wo}: ${q.methode} ohne Rumpf`);
    for (const [feld, stelle] of Object.entries(q.ergebnis ?? {})) {
      if (GESPERRTE_SCHLUESSEL.has(feld) || !FELD_RE.test(stelle)) p.push(`${wo}: Ergebnisfeld „${feld}“ ist nicht erlaubt`);
    }
    if (q.wiederholungsschutz !== undefined) {
      if (a.wirkung !== "versand" || !mitRumpf) p.push(`${wo}: Wiederholungsschutz nur bei Versand mit JSON-Rumpf`);
      if (!FELD_RE.test(q.wiederholungsschutz) || q.wiederholungsschutz.split(".").some((s) => GESPERRTE_SCHLUESSEL.has(s))) p.push(`${wo}: Feldname „${q.wiederholungsschutz}“ ist nicht erlaubt`);
    }
    if (a.versand?.beleg && q.ergebnis && !(a.versand.beleg in q.ergebnis)) p.push(`${wo}: Beleg „${a.versand.beleg}“ fehlt in der Abbildung der Antwort`);
    // Die Rueckfrage zeigt den Empfaenger: was dort steht, muss auch an den Dienst gehen.
    for (const e of a.versand?.empfaenger.flat() ?? []) if (!(e in q.abbildung)) p.push(`${wo}: Empfänger-Parameter „${e}“ wird nicht an den Dienst gesendet`);
  }
  return p;
}

// ---- Zugang --------------------------------------------------------------------------

/** Kopfzeilen fuer den Zugang, wie die Vorlage ihn vorgibt (Bearer, eigene Kopfzeilen, Basic). */
export function restZugangsKopfzeilen(v: DienstVorlage, g: McpGeheimnisse): Record<string, string> {
  const h: Record<string, string> = {};
  if (v.zugang === "zugangscode") {
    if (!g.zugangscode) throw new RestFehler(`Für ${v.name} ist kein Schlüssel hinterlegt.`, "eingabe");
    h["authorization"] = `Bearer ${g.zugangscode}`;
  } else if (v.zugang === "anmeldung") {
    if (!g.benutzer || !g.passwort) throw new RestFehler(`Für ${v.name} sind Benutzername und Passwort nicht hinterlegt.`, "eingabe");
    h["authorization"] = `Basic ${Buffer.from(`${g.benutzer}:${g.passwort}`, "utf8").toString("base64")}`;
  } else if (v.zugang === "kopfzeilen") {
    // Nur die Kopfzeilen, die die Vorlage nennt; Zusaetze aus der Eingabe fallen weg.
    const hinterlegt = Object.entries(g.kopfzeilen ?? {});
    for (const k of v.kopfzeilen ?? []) {
      const wert = hinterlegt.find(([n]) => n.toLowerCase() === k.name.toLowerCase())?.[1] ?? k.wert;
      if (wert) h[k.name] = wert;
    }
    if (Object.keys(h).length === 0) throw new RestFehler(`Für ${v.name} ist kein Zugang hinterlegt.`, "eingabe");
  } else {
    throw new RestFehler(`Vorlage ${v.name}: Diese Zugangsart gibt es für vorbereitete Dienste nicht.`, "eingabe");
  }
  for (const wert of Object.values(h)) {
    if (/[\r\n\0]/.test(wert)) throw new RestFehler(`Der hinterlegte Zugang für ${v.name} enthält unzulässige Zeichen. Bitte neu eintragen.`, "eingabe");
  }
  return h;
}

/** Werte, die in keinem Fehlertext und keinem Protokoll stehen duerfen. */
export function geheimnisWerte(g: McpGeheimnisse): string[] {
  const w: Array<string | undefined> = [g.zugangscode, g.passwort, g.clientSecret, ...Object.values(g.kopfzeilen ?? {})];
  if (g.benutzer && g.passwort) w.push(Buffer.from(`${g.benutzer}:${g.passwort}`, "utf8").toString("base64"));
  return w.filter((x): x is string => typeof x === "string" && x.length >= 4);
}

export function ohneGeheimnisse(text: string, werte: readonly string[]): string {
  let t = text;
  for (const w of werte) t = t.split(w).join("•••");
  // Sicherheitsnetz, falls ein Dienst die Kopfzeile in anderer Form zurueckspiegelt.
  return t.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 •••");
}

// ---- Argumente -----------------------------------------------------------------------

function parameterSchema(name: string, p: RestParameter, pflicht: boolean): yup.Schema {
  let s: yup.Schema;
  if (p.type === "string") {
    let t = yup.string().trim().typeError(`${name} muss Text sein`).max(p.maxLength ?? 2000, `${name} ist zu lang`);
    if (p.enum) t = t.oneOf(p.enum, `${name}: erlaubt sind ${p.enum.join(", ")}`);
    s = t;
  } else if (p.type === "boolean") {
    s = yup.boolean().typeError(`${name} muss wahr oder falsch sein`);
  } else {
    let n = yup.number().typeError(`${name} muss eine Zahl sein`);
    if (p.type === "integer") n = n.integer(`${name} muss eine ganze Zahl sein`);
    s = n;
  }
  return pflicht ? s.required(`${name} fehlt`) : s.optional();
}

/**
 * Argumente des Modells gegen die Parameter der Vorlage pruefen. Unbekannte
 * Felder fallen weg (gesendet wird ohnehin nur, was die Abbildung nennt).
 */
export function pruefeArgumente(aufruf: RestAufruf, raw: unknown): Record<string, unknown> {
  if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) throw new Error("Argumente müssen ein Objekt sein.");
  // Leere Angaben wie fehlende behandeln (Modelle schicken gern "" oder null).
  const roh = Object.fromEntries(Object.entries((raw ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "")));
  const pflicht = new Set(aufruf.parameter.required ?? []);
  const form: Record<string, yup.Schema> = {};
  for (const [name, p] of Object.entries(aufruf.parameter.properties)) form[name] = parameterSchema(name, p, pflicht.has(name));
  if (aufruf.wirkung === "versand") {
    form["vorgangsSchluessel"] = yup.string().trim().min(8, "vorgangsSchluessel ist zu kurz (mindestens 8 Zeichen)").max(200, "vorgangsSchluessel ist zu lang").required("vorgangsSchluessel fehlt");
    form["leadId"] = yup.string().trim().max(200, "leadId ist zu lang").optional();
    form["companyId"] = yup.string().trim().max(200, "companyId ist zu lang").optional();
  }
  try {
    return yup.object(form).validateSync(roh, { stripUnknown: true, abortEarly: false }) as Record<string, unknown>;
  } catch (err) {
    if (err instanceof yup.ValidationError) throw new Error(`Ungültige Argumente: ${err.errors.join("; ")}`);
    throw err;
  }
}

// ---- Datei (Parameter vom Typ „datei“) -------------------------------------------------

export interface GeladeneDatei {
  name: string;
  bytes: Uint8Array;
  groesse: number;
  /** SHA-256 der Datei (hex); steht im Ergebnis, damit die Fassung nachvollziehbar bleibt. */
  pruefsumme: string;
}

/**
 * Anschluss fuer eine Dokumenten-Ablage: loest eine Kennung in einen Pfad oder
 * in die Bytes der Datei auf. `null` = unbekannt.
 */
export type DateiQuelle = (verweis: string) => Promise<{ pfad: string; name?: string } | { bytes: Uint8Array; name: string } | null>;

function pdfName(name: string): string {
  const n = basename(name).replace(/[\r\n"\\]/g, "_").slice(0, 120) || "dokument.pdf";
  return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
}

function alsDatei(name: string, bytes: Uint8Array, maxBytes: number): GeladeneDatei {
  if (bytes.byteLength === 0) throw new RestFehler(`Die Datei „${basename(name)}“ ist leer.`, "eingabe");
  if (bytes.byteLength > maxBytes) throw new RestFehler(`Die Datei „${basename(name)}“ ist größer als ${Math.round(maxBytes / (1024 * 1024))} MB.`, "eingabe");
  // Nur PDF: die Kennung %PDF- steht am Anfang (laut Format in den ersten 1024 Bytes).
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) throw new RestFehler(`Die Datei „${basename(name)}“ ist kein PDF.`, "eingabe");
  return { name: pdfName(name), bytes, groesse: bytes.byteLength, pruefsumme: createHash("sha256").update(bytes).digest("hex") };
}

/** PDF aus einem lokalen Pfad oder ueber die Dokumenten-Ablage laden. */
export async function ladeDatei(verweis: string, opts: { quelle?: DateiQuelle | null; maxBytes?: number } = {}): Promise<GeladeneDatei> {
  const max = opts.maxBytes ?? REST_MAX_DATEI_BYTES;
  const v = verweis.trim();
  if (!v) throw new RestFehler("Die Datei fehlt.", "eingabe");
  let pfad: string | null = null;
  let name: string | undefined;
  const lokal = v.startsWith("~/") ? join(homedir(), v.slice(2)) : v;
  if (isAbsolute(lokal)) pfad = lokal;
  else if (opts.quelle) {
    const r = await opts.quelle(v).catch(() => null);
    if (r && "bytes" in r) return alsDatei(r.name, r.bytes, max);
    if (r) {
      pfad = r.pfad;
      name = r.name;
    }
  }
  if (!pfad) throw new RestFehler(`Die Datei „${v.slice(0, 120)}“ wurde nicht gefunden. Gib den vollständigen Pfad der PDF-Datei an.`, "eingabe");
  let groesse: number;
  try {
    const st = await fs.stat(pfad);
    if (!st.isFile()) throw new Error("keine Datei");
    groesse = st.size;
  } catch {
    throw new RestFehler(`Die Datei „${basename(pfad)}“ wurde nicht gefunden.`, "eingabe");
  }
  if (groesse > max) throw new RestFehler(`Die Datei „${basename(pfad)}“ ist größer als ${Math.round(max / (1024 * 1024))} MB.`, "eingabe");
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(pfad);
  } catch {
    throw new RestFehler(`Die Datei „${basename(pfad)}“ lässt sich nicht lesen.`, "eingabe");
  }
  return alsDatei(name ?? pfad, bytes, max);
}

// ---- Anfrage bauen -------------------------------------------------------------------

export interface GebauteAnfrage {
  methode: RestAnfrage["methode"];
  url: URL;
  /** JSON-Rumpf oder null. */
  json: Record<string, unknown> | null;
  /** Textfelder eines Datei-Uploads oder null. */
  formular: Array<{ feld: string; wert: string }> | null;
  dateien: Array<{ feld: string; datei: GeladeneDatei }>;
}

/** Aus einem Vorgangsschluessel immer dieselbe UUID (Version 5 der Form nach), als Wiederholungsschutz beim Dienst. */
export function schluesselUuid(schluessel: string): string {
  const h = createHash("sha1").update(`ava-vorgang:${schluessel}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function setze(ziel: Record<string, unknown>, feld: string, wert: unknown): void {
  const teile = feld.split(".");
  let o = ziel;
  for (const t of teile.slice(0, -1)) {
    if (GESPERRTE_SCHLUESSEL.has(t)) return;
    const naechstes = o[t];
    if (!naechstes || typeof naechstes !== "object" || Array.isArray(naechstes)) o[t] = {};
    o = o[t] as Record<string, unknown>;
  }
  const letztes = teile[teile.length - 1]!;
  if (!GESPERRTE_SCHLUESSEL.has(letztes)) o[letztes] = wert;
}

function innerhalb(basis: URL, url: URL): boolean {
  const wurzel = basis.pathname.replace(/\/+$/, "");
  return url.origin === basis.origin && !url.username && !url.password && (url.pathname === wurzel || url.pathname.startsWith(`${wurzel}/`));
}

/**
 * Parameter auf Pfad, Abfrage, JSON-Rumpf oder Datei-Upload abbilden. Das
 * Ergebnis liegt immer unterhalb der Basisadresse; sonst wird nichts gesendet.
 */
export function baueAnfrage(basis: URL, anfrage: RestAnfrage, args: Record<string, unknown>, dateien: Record<string, GeladeneDatei> = {}, vorgangsSchluessel?: string): GebauteAnfrage {
  const ziele = Object.entries(anfrage.abbildung);
  const pfad = anfrage.pfad.replace(PLATZHALTER_RE, (_ganz, ph: string) => {
    const param = ziele.find(([name, z]) => z.nach === "pfad" && (z.feld ?? name) === ph)?.[0];
    const wert = param === undefined ? undefined : args[param];
    const text = wert === undefined || wert === null ? "" : String(wert).trim();
    // "." und ".." wuerden den Pfad verlassen; alles andere wird kodiert (auch / und %).
    if (!text || text === "." || text === "..") throw new RestFehler(`${param ?? ph} fehlt oder ist ungültig.`, "eingabe");
    return encodeURIComponent(text);
  });
  let url: URL;
  try {
    url = new URL(`${basis.origin}${basis.pathname.replace(/\/+$/, "")}${pfad}`);
  } catch {
    throw new RestFehler("Die Adresse des Aufrufs ist ungültig.", "eingabe");
  }
  for (const [k, v] of Object.entries(anfrage.fest?.query ?? {})) url.searchParams.set(k, v);
  let json: Record<string, unknown> | null = anfrage.fest?.rumpf ? { ...anfrage.fest.rumpf } : null;
  let formular: Array<{ feld: string; wert: string }> | null = anfrage.fest?.formular ? Object.entries(anfrage.fest.formular).map(([feld, wert]) => ({ feld, wert })) : null;
  const upload: Array<{ feld: string; datei: GeladeneDatei }> = [];
  for (const [param, ziel] of ziele) {
    const wert = args[param];
    if (wert === undefined || wert === null) continue;
    const feld = ziel.feld ?? param;
    if (ziel.nach === "query") url.searchParams.set(feld, String(wert));
    else if (ziel.nach === "rumpf") {
      json ??= {};
      setze(json, feld, wert);
    } else if (ziel.nach === "formular") {
      formular ??= [];
      formular.push({ feld, wert: String(wert) });
    } else if (ziel.nach === "datei") {
      const d = dateien[param];
      if (!d) throw new RestFehler(`Die Datei für ${param} fehlt.`, "eingabe");
      upload.push({ feld, datei: d });
    }
  }
  if (anfrage.wiederholungsschutz && vorgangsSchluessel) setze((json ??= {}), anfrage.wiederholungsschutz, schluesselUuid(vorgangsSchluessel));
  if (!innerhalb(basis, url)) throw new RestFehler("Der Aufruf läge außerhalb der Adresse des Dienstes und wurde nicht gesendet.", "eingabe");
  if (upload.length > 0) formular ??= [];
  return { methode: anfrage.methode, url, json, formular, dateien: upload };
}

/** Anfrage fuer den Verbindungstest (harmloser Lesezugriff). */
export function baueTestAnfrage(basis: URL, test: RestTest): GebauteAnfrage {
  return baueAnfrage(basis, { methode: "GET", pfad: test.pfad, abbildung: {} }, {});
}

// ---- Senden --------------------------------------------------------------------------

export interface RestAntwort {
  status: number;
  /** Geparste Antwort oder null (leer, kein JSON). */
  json: unknown;
}

export interface SendeOptionen {
  zeitlimitMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  /** Werte, die aus Fehlertexten entfernt werden. */
  geheim: readonly string[];
}

const SICHER_NICHT_GESENDET_RE = /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|CERT_|ERR_TLS_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|ERR_INVALID_URL)/;

function ursache(err: unknown): string {
  const c = (err as { cause?: { code?: unknown } } | null)?.cause;
  return typeof c?.code === "string" ? c.code : "";
}

/** Aus einer JSON-Fehlerantwort nur den Satz fuer Menschen (`message`, `error`, `detail`), sonst den Text wie er ist. */
export function fehlerKlartext(text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, unknown> | null;
    const innen = j && typeof j.error === "object" && j.error !== null ? (j.error as Record<string, unknown>) : j;
    for (const feld of ["message", "detail", "error", "title"]) {
      const v = innen?.[feld] ?? j?.[feld];
      if (typeof v === "string" && v.trim()) return v;
    }
  } catch {
    // kein JSON: Text so weitergeben
  }
  return text;
}

/**
 * Eine gebaute Anfrage senden. Wirft `RestFehler` mit der Art des Ausgangs; die
 * Meldung enthaelt nie Zugangsdaten.
 */
export async function sende(a: GebauteAnfrage, zugang: Record<string, string>, opts: SendeOptionen): Promise<RestAntwort> {
  if (opts.signal?.aborted) throw new RestFehler("Der Aufruf wurde abgebrochen, bevor er gesendet wurde.", "nicht_gesendet");
  const headers = new Headers({ accept: "application/json", "user-agent": "ava-desktop" });
  let body: string | FormData | undefined;
  if (a.formular) {
    const f = new FormData();
    for (const { feld, wert } of a.formular) f.append(feld, wert);
    for (const { feld, datei } of a.dateien) f.append(feld, new Blob([Buffer.from(datei.bytes)], { type: "application/pdf" }), datei.name);
    body = f;
  } else if (a.json) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(a.json);
  }
  try {
    for (const [k, v] of Object.entries(zugang)) headers.set(k, v);
  } catch {
    throw new RestFehler("Der hinterlegte Zugang enthält unzulässige Zeichen. Bitte neu eintragen.", "eingabe");
  }

  const abbruch = new AbortController();
  let zeitAbgelaufen = false;
  const timer = setTimeout(() => {
    zeitAbgelaufen = true;
    abbruch.abort();
  }, opts.zeitlimitMs);
  const vonAussen = (): void => abbruch.abort();
  opts.signal?.addEventListener("abort", vonAussen, { once: true });
  const sekunden = Math.max(1, Math.round(opts.zeitlimitMs / 1000));
  try {
    let res: Response;
    try {
      // redirect "manual": keine Umleitung, schon gar nicht auf einen anderen Host.
      res = await fetch(a.url, { method: a.methode, headers, body, redirect: "manual", signal: abbruch.signal });
    } catch (err) {
      if (zeitAbgelaufen) throw new RestFehler(`Zeitüberschreitung: Der Dienst hat nach ${sekunden} s nicht geantwortet.`, "ungewiss");
      if (opts.signal?.aborted) throw new RestFehler("Der Aufruf wurde unterwegs abgebrochen.", "ungewiss");
      const code = ursache(err);
      if (SICHER_NICHT_GESENDET_RE.test(code)) throw new RestFehler("Der Dienst ist nicht erreichbar. Internetverbindung prüfen.", "nicht_gesendet");
      throw new RestFehler(`Die Verbindung zum Dienst ist abgebrochen${code ? ` (${code})` : ""}.`, "ungewiss");
    }
    const status = res.status;
    let text = "";
    let zuGross = false;
    let abgerissen = false;
    try {
      const leser = res.body?.getReader();
      if (leser) {
        const teile: Uint8Array[] = [];
        let n = 0;
        for (;;) {
          const { done, value } = await leser.read();
          if (done) break;
          n += value.byteLength;
          if (n > opts.maxBytes) {
            zuGross = true;
            await leser.cancel().catch(() => undefined);
            break;
          }
          teile.push(value);
        }
        if (!zuGross) text = Buffer.concat(teile).toString("utf8");
      }
    } catch {
      abgerissen = true;
    }
    const kurz = ohneGeheimnisse(fehlerKlartext(text).replace(/\s+/g, " ").trim().slice(0, 300), opts.geheim);
    if (status >= 300 && status < 400) throw new RestFehler(`Der Dienst leitet auf eine andere Adresse um (Status ${status}). AVA folgt dem nicht.`, "ungewiss", status);
    if (status === 401 || status === 403) throw new RestFehler(`Status ${status}: Der Dienst lehnt den Zugang ab.`, "abgelehnt", status);
    if (status >= 400 && status < 500) throw new RestFehler(`Der Dienst lehnt den Aufruf ab (Status ${status})${kurz ? `: ${kurz}` : ""}`, "abgelehnt", status);
    if (status < 200 || status >= 500) throw new RestFehler(`Der Dienst meldet einen Fehler (Status ${status})${kurz ? `: ${kurz}` : ""}`, "ungewiss", status);
    if (zuGross) throw new RestFehler(`Die Antwort des Dienstes ist größer als erlaubt (${Math.round(opts.maxBytes / 1024)} KB).`, "antwort", status);
    if (abgerissen) throw new RestFehler(zeitAbgelaufen ? `Zeitüberschreitung beim Lesen der Antwort (${sekunden} s).` : "Die Antwort des Dienstes brach ab.", "antwort", status);
    let json: unknown = null;
    if (text.trim()) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status, json };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", vonAussen);
  }
}

// ---- Antwort abbilden ----------------------------------------------------------------

export type RestErgebnisWert = string | number | boolean | null;

const SKALAR = yup
  .mixed<string | number | boolean>()
  .nullable()
  .test("skalar", "kein einfacher Wert", (v) => v === null || v === undefined || typeof v === "string" || typeof v === "number" || typeof v === "boolean");

function skalar(v: unknown): RestErgebnisWert {
  if (typeof v === "string") return v.length > 1000 ? `${v.slice(0, 999)}…` : v;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  return null;
}

function lese(json: unknown, stelle: string): unknown {
  let o: unknown = json;
  for (const t of stelle.split(".")) {
    if (o === null || typeof o !== "object" || GESPERRTE_SCHLUESSEL.has(t)) return undefined;
    if (Array.isArray(o)) o = /^\d+$/.test(t) ? o[Number(t)] : undefined;
    else o = Object.prototype.hasOwnProperty.call(o, t) ? (o as Record<string, unknown>)[t] : undefined;
  }
  return o;
}

/**
 * Antwort des Dienstes auf ein kleines Ergebnisobjekt abbilden: die Felder aus
 * der Vorlage, sonst die einfachen Felder der obersten Ebene (hoechstens 20).
 */
export function ergebnisAus(anfrage: RestAnfrage, json: unknown): Record<string, RestErgebnisWert> {
  const roh: Record<string, RestErgebnisWert> = {};
  if (anfrage.ergebnis) {
    for (const [feld, stelle] of Object.entries(anfrage.ergebnis)) roh[feld] = skalar(lese(json, stelle));
  } else if (json && typeof json === "object" && !Array.isArray(json)) {
    for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
      if (Object.keys(roh).length >= 20) break;
      if (GESPERRTE_SCHLUESSEL.has(k) || !/^[A-Za-z0-9_-]{1,60}$/.test(k) || v === null || typeof v === "object") continue;
      roh[k] = skalar(v);
    }
  }
  const form = yup.object(Object.fromEntries(Object.keys(roh).map((k) => [k, SKALAR])));
  return form.validateSync(roh, { stripUnknown: true }) as Record<string, RestErgebnisWert>;
}

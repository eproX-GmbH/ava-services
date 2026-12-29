// Werkzeug-Rollen fuer Vorlagen (docs/PLAN_CLOSE_MCP.md, C5): Vorlagen, die
// Werkzeuge verbundener Dienste nutzen (Close, CompLeadly), kennen deren genaue
// Namen und Felder nicht — die stehen erst fest, wenn der Nutzer den Dienst
// verbunden hat. Eine Rolle beschreibt, welcher Dienst und welche Art Werkzeug
// gemeint ist; beim Anlegen wird sie gegen die tatsaechlich registrierten
// mcp_<dienst>_<werkzeug> aufgeloest. Semantische Argumente ("@leadId",
// "@text") werden auf die Feldnamen im Schema des Werkzeugs abgebildet.
//
// docs/PLAN_KONTAKTSTRECKE.md, KS7: Das Dienst-Muster ist optional. Eine Rolle
// ohne Muster nennt nur die Art des Werkzeugs („Brief versenden“, „Notiz
// ablegen“) und passt auf jeden verbundenen Dienst, der sie erfuellt: Dienste aus
// Vorlagen melden die Rolle je Aufruf selbst (`rolleMelden`), bei den uebrigen
// entscheiden wie bisher bevorzugte Namen und Muster. Erfuellen mehrere Dienste
// die Rolle, waehlt der Nutzer (Auswahl wie bei einem nicht erkannten Werkzeug).

import type { Tool } from "../agent/types";
import type { WerkzeugRollenArt } from "../../shared/dienst-vorlagen";
import { toolActionKind } from "./catalog";

export interface WerkzeugRolle {
  /**
   * Anzeigename des Dienstes ("Close", "CompLeadly"); bei Rollen ohne
   * Dienst-Muster die Art des Dienstes ("Briefdienst").
   */
  dienstName: string;
  /**
   * Muster auf den Kurznamen des Dienstes (slug aus den Einstellungen). Fehlt
   * es, gilt die Rolle fuer jeden verbundenen Dienst, der sie erfuellt.
   */
  dienst?: RegExp;
  /** Art des Werkzeugs; Dienste aus Vorlagen melden sie je Aufruf (`rolleMelden`). */
  art?: WerkzeugRollenArt;
  /** Bevorzugte Original-Werkzeugnamen in Reihenfolge (exakt, ohne Praefix). */
  namen?: string[];
  /** Rueckfall-Muster auf den Original-Werkzeugnamen. */
  muster?: RegExp;
  /**
   * Semantische Angaben ("linkedinUrl", "zielgruppe"), fuer die das Werkzeug ein Feld haben muss.
   * Der Name allein genuegt oft nicht: „Lead anlegen“ kennt keine Zielgruppe.
   */
  braucht?: string[];
  /** Wofuer die Rolle steht (Anzeige, Rueckfrage). */
  zweck: string;
}

// Welche angemeldeten Werkzeuge welche Rolle erfuellen (gemeldet beim Verbinden
// eines Dienstes aus einer Vorlage, vergessen beim Trennen).
const gemeldeteRollen = new Map<string, WerkzeugRollenArt>();

export function rolleMelden(werkzeug: string, art: WerkzeugRollenArt): void {
  gemeldeteRollen.set(werkzeug, art);
}

export function rolleVergessen(werkzeug: string): void {
  gemeldeteRollen.delete(werkzeug);
}

export function gemeldeteRolle(werkzeug: string): WerkzeugRollenArt | null {
  return gemeldeteRollen.get(werkzeug) ?? null;
}

/**
 * Rollen ohne Dienst-Muster: nur die Art des Werkzeugs. Namen und Muster greifen
 * bei Diensten, die ihre Rollen nicht selbst melden (Werkzeugdienste wie Close).
 */
export const ALLGEMEINE_ROLLEN: Record<WerkzeugRollenArt, WerkzeugRolle> = {
  brief_versenden: {
    dienstName: "Briefdienst",
    art: "brief_versenden",
    namen: ["send_letter", "create_letter"],
    muster: /^(send|create|post|submit)_(a_)?(letter|brief)s?$|^(letter|brief)_(send|versenden)$|^brief_versenden$/i,
    zweck: "Brief versenden",
  },
  kontakt_anlegen: {
    dienstName: "Kontaktverwaltung",
    art: "kontakt_anlegen",
    namen: ["create_lead", "create_contact"],
    muster: /^(create|add|upsert)_(a_)?(lead|contact|person)s?$/i,
    zweck: "Kontakt oder Lead anlegen",
  },
  notiz_ablegen: {
    dienstName: "Kontaktverwaltung",
    art: "notiz_ablegen",
    namen: ["create_note"],
    muster: /^(create|add|log|write)_(a_)?notes?$/i,
    zweck: "Notiz ablegen",
  },
  aufgabe_anlegen: {
    dienstName: "Kontaktverwaltung",
    art: "aufgabe_anlegen",
    namen: ["create_task"],
    muster: /^(create|add)_(a_)?(task|todo)s?$/i,
    zweck: "Aufgabe anlegen",
  },
};

/** Rolle, die nur die Art des Werkzeugs nennt; `zweck` laesst sich je Vorlage genauer fassen. */
export function allgemeineRolle(art: WerkzeugRollenArt, zweck?: string): WerkzeugRolle {
  return { ...ALLGEMEINE_ROLLEN[art], ...(zweck ? { zweck } : {}) };
}

/** Semantische Felder → moegliche Feldnamen im Schema des Dienstes. */
const SYNONYME: Record<string, string[]> = {
  leadId: ["lead_id", "leadId", "lead", "leadID"],
  text: ["note", "text", "body", "content", "description", "message", "note_text"],
  linkedinUrl: ["linkedin_url", "linkedinUrl", "linkedInUrl", "profile_url", "profileUrl", "linkedinProfile", "linkedin_profile", "linkedinProfileUrl", "linkedin_profile_url", "profile_link_linkedin", "linkedin", "profile", "url"],
  name: ["name", "full_name", "fullName", "display_name"],
  vorname: ["first_name", "firstName", "vorname"],
  nachname: ["last_name", "lastName", "nachname"],
  firma: ["company", "company_name", "companyName", "organization"],
  position: ["position", "job_position", "jobPosition", "job_title", "jobTitle", "title", "headline"],
  zielgruppe: ["searchListName", "search_list_name", "target_audience", "targetAudience", "audience", "list_name", "listName", "list"],
  email: ["email", "email_address", "emailAddress"],
  // Anschrift und Dokument (Brief versenden, Kontakt anlegen).
  anrede: ["salutation", "anrede"],
  strasse: ["street", "address_line1", "addressLine1", "address1", "street_address", "strasse"],
  plz: ["zip", "zip_code", "zipCode", "postal_code", "postalCode", "postcode", "plz"],
  ort: ["city", "town", "ort"],
  land: ["country", "country_code", "countryCode", "land"],
  datei: ["file", "pdf", "document", "datei"],
  // Beim Dienst angelegter Brief, den er statt einer Datei verschickt.
  briefvorlage: ["briefId", "letterId", "letter_id", "templateId", "template_id"],
  kennung: ["id", "letter_id", "letterId", "kennung"],
};

export interface AufgeloesteRolle {
  rolle: string;
  tool: string | null;
  kandidaten: Array<{ name: string; summary: string }>;
}

function slugAus(tool: Tool): string | null {
  const m = /^mcp:(.+)$/.exec(tool.category ?? "");
  return m ? m[1]! : null;
}

function originalName(tool: Tool, slug: string): string {
  return tool.name.startsWith(`mcp_${slug}_`) ? tool.name.slice(`mcp_${slug}_`.length) : tool.name;
}

/**
 * Name ohne den Namen des Dienstes davor: „compleadly_blocklist_create“ → „blocklist_create“. Sonst
 * trifft ein Muster wie /lead.*create/ schon den Dienstnamen („comp-LEAD-ly“) und damit alles.
 */
function werkzeugKern(tool: Tool, slug: string): string {
  const name = originalName(tool, slug);
  const m = /^([a-z0-9]{3,})[_.-](.+)$/i.exec(name);
  return m && slug.toLowerCase().replace(/[^a-z0-9]/g, "").includes(m[1]!.toLowerCase()) ? m[2]! : name;
}

const schreibend = (t: Tool): boolean => ["additive", "mutating"].includes(toolActionKind(t.name));

/** Unter den passenden Werkzeugen das, dessen Pflichtfelder sich fuellen lassen und das am meisten Angaben aufnimmt. */
function bestes(treffer: Tool[], def: WerkzeugRolle, argumente?: Record<string, unknown>): Tool | undefined {
  const geeignet = treffer.filter((t) => (def.braucht ?? []).every((b) => feldFuer(b, t) !== undefined));
  if (!argumente) return geeignet[0];
  const wert = (t: Tool): [number, number] => {
    const a = argumenteAbbilden(argumente, t);
    return [a.offenePflichtfelder.length, -Object.keys(a.args).length];
  };
  return geeignet.map((t) => ({ t, w: wert(t) })).sort((x, y) => x.w[0] - y.w[0] || x.w[1] - y.w[1])[0]?.t;
}

const alsKandidat = (t: Tool): { name: string; summary: string } => ({ name: t.name, summary: t.summary ?? t.description.slice(0, 140) });

/**
 * Rolle ohne Dienst-Muster: je verbundenem Dienst das Werkzeug suchen, das die
 * Rolle erfuellt. Genau ein Dienst = aufgeloest; mehrere = Auswahl; keiner = offen
 * (ohne Kandidaten, die Vorlage meldet dann den fehlenden Dienst).
 */
function ohneDienstAufloesen(rolle: string, def: WerkzeugRolle, tools: Tool[], vorgabe?: string): AufgeloesteRolle {
  const jeDienst = new Map<string, Tool[]>();
  for (const t of tools) {
    const slug = slugAus(t);
    if (slug === null) continue;
    const liste = jeDienst.get(slug) ?? [];
    liste.push(t);
    jeDienst.set(slug, liste);
  }
  const treffer: Tool[] = [];
  for (const [slug, liste] of jeDienst) {
    // 1. Der Dienst meldet die Rolle selbst (Vorlage).
    const gemeldet = def.art ? liste.find((t) => gemeldeteRollen.get(t.name) === def.art) : undefined;
    if (gemeldet) {
      treffer.push(gemeldet);
      continue;
    }
    // 2. Namen und Muster wie bisher, aber nur schreibende, nicht loeschende
    //    Werkzeuge, und keine, die eine andere Rolle gemeldet haben.
    const frei = liste.filter((t) => !gemeldeteRollen.has(t.name) && schreibend(t));
    const nachName = (def.namen ?? []).map((n) => frei.find((t) => originalName(t, slug).toLowerCase() === n.toLowerCase())).find(Boolean);
    const nachMuster = nachName ?? (def.muster ? frei.find((t) => def.muster!.test(originalName(t, slug)) || def.muster!.test(werkzeugKern(t, slug))) : undefined);
    if (nachMuster) treffer.push(nachMuster);
  }
  const kandidaten = treffer.map(alsKandidat);
  // Die Vorgabe des Nutzers gilt fuer jedes Werkzeug eines verbundenen Dienstes.
  if (vorgabe) return { rolle, tool: tools.some((t) => t.name === vorgabe && slugAus(t) !== null) ? vorgabe : null, kandidaten };
  return { rolle, tool: treffer.length === 1 ? treffer[0]!.name : null, kandidaten };
}

/**
 * Rolle gegen die registrierten Werkzeuge aufloesen (oder die vom Nutzer gewaehlte Vorgabe pruefen).
 * `argumente` = die semantischen Angaben der Vorlage; passen mehrere Werkzeuge, entscheiden sie.
 */
export function rolleAufloesen(rolle: string, def: WerkzeugRolle, tools: Tool[], vorgabe?: string, argumente?: Record<string, unknown>): AufgeloesteRolle {
  const muster = def.dienst;
  if (!muster) return ohneDienstAufloesen(rolle, def, tools, vorgabe);
  const desDienstes = tools.filter((t) => {
    const slug = slugAus(t);
    return slug !== null && muster.test(slug);
  });
  const kandidaten = desDienstes.map((t) => ({ name: t.name, summary: t.summary ?? t.description.slice(0, 140) }));
  if (vorgabe) return { rolle, tool: desDienstes.some((t) => t.name === vorgabe) ? vorgabe : null, kandidaten };
  if (def.art) {
    const gemeldet = desDienstes.find((t) => gemeldeteRollen.get(t.name) === def.art);
    if (gemeldet) return { rolle, tool: gemeldet.name, kandidaten };
  }
  for (const n of def.namen ?? []) {
    const treffer = desDienstes.find((t) => originalName(t, slugAus(t)!).toLowerCase() === n.toLowerCase());
    if (treffer) return { rolle, tool: treffer.name, kandidaten };
  }
  if (def.muster) {
    const treffer = bestes(desDienstes.filter((t) => schreibend(t) && def.muster!.test(werkzeugKern(t, slugAus(t)!))), def, argumente);
    if (treffer) return { rolle, tool: treffer.name, kandidaten };
  }
  return { rolle, tool: null, kandidaten };
}

/** Feld des Werkzeugs, das eine semantische Angabe aufnimmt. */
export function feldFuer(sem: string, tool: Tool): string | undefined {
  const felder = Object.keys(((tool.parameters ?? {}) as { properties?: Record<string, unknown> }).properties ?? {});
  // Der eigene Name gilt als letzter Rueckfall (Werkzeuge aus Vorlagen tragen deutsche Feldnamen).
  const moegliche = [...(SYNONYME[sem] ?? []), sem];
  return moegliche.find((m) => felder.includes(m)) ?? moegliche.map((m) => felder.find((f) => f.toLowerCase() === m.toLowerCase())).find(Boolean);
}

/**
 * Semantische Argumente ("@leadId": "{{ … }}") auf die Felder des Werkzeugs
 * abbilden. Unbekannte semantische Felder fallen weg; normale Argumente bleiben.
 * Liefert zusaetzlich Pflichtfelder des Werkzeugs, die nicht belegt sind.
 */
export function argumenteAbbilden(args: Record<string, unknown>, tool: Tool): { args: Record<string, unknown>; offenePflichtfelder: string[] } {
  const schema = (tool.parameters ?? {}) as { required?: string[] };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (!k.startsWith("@")) {
      out[k] = v;
      continue;
    }
    const feld = feldFuer(k.slice(1), tool);
    if (feld && !(feld in out)) out[feld] = v;
  }
  const offenePflichtfelder = (schema.required ?? []).filter((r) => !(r in out));
  return { args: out, offenePflichtfelder };
}

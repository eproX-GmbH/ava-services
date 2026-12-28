import * as yup from "yup";
import { defineTool } from "../define-tool";
import type { Tool, ToolContext } from "../types";
import type { IcpProfile } from "../icp-store";
import type { UserProfile } from "../../../shared/types";
import type { GeneralMemoryEntry } from "../general-memory";
import type { GatewayClient } from "../gateway-client";
import type { KontaktAktivitaet, KontaktLead } from "../../../shared/kontaktstrecke-types";
import { eintragDerPerson } from "../../../shared/kontaktstrecke-person";
import { kopiertextBlock, kopiertextLink } from "../../../shared/kopiertext";
import {
  aufhaengerBilden,
  anspracheTextPruefen,
  briefPruefen,
  anrufPruefen,
  verlaufZusammenfassen,
  entwurfsartVon,
  ART_KANAL,
  ENTWURFSARTEN,
  LAENGE,
  LINKEDIN_VERNETZUNG_MAX_ZEICHEN,
  KOMMENTAR_WOERTER,
  BRIEF,
  ANRUF,
  type Aufhaenger,
  type Entwurfsart,
  type Kanal,
  type Verlauf,
  type VerlaufEintrag,
  type VerlaufStand,
} from "../ansprache-logik";

// Erstansprache (docs/PLAN_ERSTANSPRACHE.md, A2/A3/A5).
//
// Befund Patrick 2026-11-19: Bis eine Ansprache an IEF-Werner alle Daten nutzte, brauchte es acht
// bis zehn Runden, weil das Modell jede Quelle erst holte, wenn der Nutzer sie verlangte.
// `ansprache_vorbereiten` holt in EINEM Aufruf alles, was AVA zu Firma und Ansprechpartner weiss,
// legt das eigene Angebot (Idealkundenprofil: Angebot, Nutzen, Kundenbeispiele) und den
// gemerkten Ansprache-Stil dazu und ordnet die staerksten Aufhaenger. `ansprache_pruefen` prueft
// den Entwurf deterministisch gegen genau diese Aufhaenger.
//
// Die Daten kommen ueber die vorhandenen Werkzeuge (company_get mit Bereichen, firmen_ereignisse,
// alerts_list, buying_center_anzeigen), damit Regeln wie Steckbrief/Ruhend, Kompaktform und
// Rechte an einer Stelle bleiben.
//
// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md, KS5/KS6/KS8): weitere Entwurfsarten ueber `art`
// (Notiz zur Kontaktanfrage, Nachricht, Kommentar-Antwort, Brief, Anrufleitfaden) und der
// bisherige Verlauf zur Firma aus dem Protokoll im Gateway. AVA schreibt nur: LinkedIn-Texte
// kopiert und sendet der Mensch selbst, anrufen tut er auch selbst.

export const STIL_TAG = "ansprache";

export interface AnspracheDeps {
  /** Ein anderes registriertes Werkzeug aufrufen (Argumente werden wie vom Modell geprueft). */
  rufe: (name: string, args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
  icp: () => IcpProfile | null;
  profil: () => UserProfile | null;
  /** Gemerkte Stilregeln fuer Ansprachen (Tag „ansprache“). */
  stil: () => GeneralMemoryEntry[];
  /** Fuer den Verlauf der Kontaktstrecke. Fehlt er, gibt es nur den Verlauf, den der Aufrufer mitgibt. */
  gateway?: Pick<GatewayClient, "request">;
}

interface Vorbereitung {
  aufhaenger: Aufhaenger[];
  empfaenger: string | null;
  kanal: Kanal;
  art: Entwurfsart;
  /** Worauf sich Notiz bzw. Kommentar-Antwort beziehen duerfen (Anlass des Nutzers, Kommentar, Beitrag). */
  bezug: Array<string | null | undefined>;
  verlauf: Verlauf | null;
  /** Texte, aus denen Zahlen stammen duerfen (eigenes Angebot, Anlass des Nutzers). */
  belege: Array<string | null | undefined>;
  zeit: number;
}

/** Letzte Vorbereitung je Firma, damit ansprache_pruefen ohne erneutes Laden pruefen kann. */
const zuletzt = new Map<string, Vorbereitung>();

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Obj[]) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const falten = (s: string) => s.toLocaleLowerCase("de-DE").normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Markdown-Profil zu schlichtem Text, gekuerzt. */
function schlicht(md: string | null, max: number): string | null {
  if (!md) return null;
  const t = md
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max).replace(/\s+\S*$/, "")} …` : t;
}

// Rollenbegriff statt Name („an den Vertriebsleiter“): Woerter, die in der Rolle stehen muessen.
const ROLLEN_SUCHE: Array<[RegExp, RegExp]> = [
  [/vertrieb|verkauf|sales|cso|cco|commercial/, /vertrieb|verkauf|sales|cso|cco|commercial|business development/],
  [/einkauf|beschaffung|procurement|purchas|cpo/, /einkauf|beschaffung|procurement|purchas|cpo|supply chain/],
  [/geschaeftsf|ceo|inhaber|vorstand|managing/, /geschaeftsf|ceo|inhaber|vorstand|managing director|geschaeftsleitung/],
  [/marketing|cmo/, /marketing|cmo|kommunikation/],
  [/\bit\b|cio|cto|digital|edv/, /\bit\b|cio|cto|digital|edv|informatik/],
  [/personal|hr\b|chro|people/, /personal|\bhr\b|chro|people|human resources/],
  [/finanz|cfo|kaufmaenn|controlling/, /finanz|cfo|kaufmaenn|controlling/],
  [/technik|produktion|engineering|coo|werk/, /technik|produktion|engineering|coo|werkleit|betriebsleit/],
];
const LEITUNG_WORT = /leit|head|director|direktor|chief|vp|vice president|geschaeftsf|vorstand|ceo|cso|cco|cfo|cio|cto|cmo|cpo|coo/;

/** Personen, deren Rolle zum Rollenbegriff passt; Leitung zuerst. */
function nachRolle(personen: Obj[], begriff: string): Obj[] {
  const b = falten(begriff);
  const paar = ROLLEN_SUCHE.find(([such]) => such.test(b));
  if (!paar) return [];
  const leitungGewollt = LEITUNG_WORT.test(b);
  return personen
    .filter((p) => paar[1].test(falten(String(p["rolle"] ?? ""))))
    .sort((x, y) => {
      const lx = LEITUNG_WORT.test(falten(String(x["rolle"] ?? ""))) ? 1 : 0;
      const ly = LEITUNG_WORT.test(falten(String(y["rolle"] ?? ""))) ? 1 : 0;
      return leitungGewollt ? ly - lx : 0;
    });
}

const ROLLE_WICHTIG = /(geschäftsf|geschaeftsf|vorstand|ceo|inhaber|leiter|leitung|head|director|chief|vertrieb|sales|einkauf|procurement|technik|engineering|it\b|produktion|marketing)/i;

// ---- Verlauf der Kontaktstrecke ------------------------------------------------

type VerlaufAntwort = { lead: KontaktLead | null; aktivitaeten: KontaktAktivitaet[]; weitere?: Array<{ lead: KontaktLead; aktivitaeten: KontaktAktivitaet[] }> };

const freitext = () => yup.string().trim().nullable();
const aktivitaetSchema = yup.object({
  kanal: yup.string().trim().max(40).required(),
  ereignis: yup.string().trim().max(40).required(),
  zeitpunkt: yup.string().trim().max(40).required(),
  klasse: freitext(),
  ergebnis: freitext(),
  notiz: freitext(),
});
const leadSchema = yup.object({
  status: yup.string().trim().max(40).required(),
  personId: freitext(),
  personName: freitext(),
  pausiertBis: freitext(),
  stoppGrund: freitext(),
});
const eintragSchema = yup.object({
  zeitpunkt: freitext(),
  kanal: yup.string().trim().lowercase().nullable(),
  ereignis: yup.string().trim().lowercase().nullable(),
  klasse: yup.string().trim().lowercase().nullable(),
  ergebnis: yup.string().trim().lowercase().nullable(),
  notiz: freitext(),
});

function gueltig<T>(schema: yup.Schema<T>, wert: unknown): T | null {
  try {
    return schema.validateSync(wert, { stripUnknown: true });
  } catch {
    return null;
  }
}

type Protokoll = { eintraege: VerlaufEintrag[]; stand: (VerlaufStand & { personId?: string | null }) | null };

/**
 * Bisherige Kontakte zur Firma aus dem Protokoll der Kontaktstrecke. Kein Lead (404), Route noch
 * nicht ausgerollt, kein Netz: still „kein Verlauf“; die Vorbereitung darf daran nicht scheitern.
 * Eintraege, die nicht zur erwarteten Form passen, fallen einzeln weg.
 */
export async function verlaufLaden(gateway: AnspracheDeps["gateway"], companyId: string, signal?: AbortSignal): Promise<Protokoll[]> {
  if (!gateway) return [];
  try {
    const antwort = obj(await gateway.request<VerlaufAntwort>(`/v1/kontaktstrecke/leads/firma/${encodeURIComponent(companyId)}`, { signal }));
    return [antwort, ...arr(antwort["weitere"])].map((r) => {
      const eintraege: VerlaufEintrag[] = [];
      for (const a of Array.isArray(r["aktivitaeten"]) ? (r["aktivitaeten"] as unknown[]) : []) {
        const e = gueltig(aktivitaetSchema, a);
        if (e) eintraege.push(e);
      }
      return { eintraege, stand: r["lead"] ? gueltig(leadSchema, r["lead"]) : null };
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  }
}

/**
 * Verlauf und Stand der Person, an die geschrieben wird. Haben mehrere Personen der Firma je einen
 * eigenen Lead und ist sie nicht dabei, gehoert der Verlauf der anderen nicht in ihren Text.
 */
export function protokollFuer(alle: Protokoll[], person: { personId?: string | null; name?: string | null }): Protokoll {
  const leer: Protokoll = { eintraege: [], stand: null };
  if (alle.length <= 1) return alle[0] ?? leer;
  return eintragDerPerson(alle, person, (p) => ({ personId: p.stand?.personId ?? null, personName: p.stand?.personName ?? null })) ?? leer;
}

const KANAL_GLEICH: Record<string, string> = { email: "mail", "e-mail": "mail", anruf: "telefon", telefonat: "telefon", phone: "telefon", post: "brief" };

/** `verlauf` des Aufrufers: Liste von Eintraegen, Liste von Saetzen oder ein Text (je Zeile ein Eintrag). */
export function verlaufAusArgument(v: unknown): VerlaufEintrag[] {
  const roh: unknown[] = typeof v === "string" ? v.split(/\n+/) : Array.isArray(v) ? v : [];
  const aus: VerlaufEintrag[] = [];
  for (const x of roh.slice(0, 60)) {
    if (typeof x === "string") {
      if (x.trim()) aus.push({ notiz: x.trim() });
      continue;
    }
    const e = gueltig(eintragSchema, x);
    if (e) aus.push({ ...e, kanal: e.kanal ? (KANAL_GLEICH[e.kanal] ?? e.kanal) : e.kanal });
  }
  return aus;
}

// ---- Regeln je Entwurfsart -----------------------------------------------------

const ANREDE = "Sie, außer stil oder Gespräch sagen Du; bei Erstansprachen NICHT nach Du/Sie fragen";
const SELBST_SENDEN = "AVA sendet nichts auf LinkedIn: Der Nutzer kopiert den Text und sendet ihn selbst. Nie behaupten, etwas sei gesendet.";
const TITEL: Record<Entwurfsart, string> = {
  mail: "E-Mail",
  linkedin_nachricht: "Nachricht auf LinkedIn",
  linkedin_vernetzung: "Notiz zur Kontaktanfrage",
  linkedin_kommentar: "Antwort auf den Kommentar",
  brief: "Brief",
  anruf: "Leitfaden für den Anruf",
};

/** Kopfzeile fuer den ```kopiertext-Block (eine Zeile JSON); der Link stammt aus den Daten, nicht vom Modell. */
function kopiertextKopf(art: Entwurfsart, link: string | null): string {
  return JSON.stringify({
    titel: TITEL[art],
    kanal: ART_KANAL[art],
    ...(link ? { link } : {}),
    ...(art === "linkedin_vernetzung" ? { maxZeichen: LINKEDIN_VERNETZUNG_MAX_ZEICHEN } : {}),
  });
}

function regelnFuer(art: Entwurfsart, o: { profilLink: string | null; beitragLink: string | null; hatVerlauf: boolean }): Obj {
  const kanal = ART_KANAL[art];
  const blockZeile = "Als ```kopiertext ausgeben: erste Zeile genau `kopiertextKopf`, ab der zweiten Zeile der reine Text.";
  switch (art) {
    case "linkedin_vernetzung":
      return {
        art,
        kanal,
        anrede: ANREDE,
        zeichenMax: LINKEDIN_VERNETZUNG_MAX_ZEICHEN,
        aufbau: "Anrede → EIN konkreter Bezug (stärkster Aufhänger oder Anlass des Nutzers) → warum vernetzen. Kein Angebot, keine Werbung, kein Link, höchstens eine Frage.",
        ausgabe: blockZeile,
        kopiertextKopf: kopiertextKopf(art, o.profilLink),
        selbstSenden: SELBST_SENDEN,
        danach: "Entwurf mit ansprache_pruefen prüfen (zählt die Zeichen gegen die harte Grenze); bei Mängeln EINMAL überarbeiten, dann ausgeben.",
      };
    case "linkedin_kommentar":
      return {
        art,
        kanal,
        anrede: "wie die Person im Kommentar schreibt (Du oder Sie); im Zweifel Sie",
        laengeWoerter: `${KOMMENTAR_WOERTER.min}–${KOMMENTAR_WOERTER.max}`,
        aufbau: "Einen Punkt aus dem Kommentar aufgreifen → ein fachlicher Gedanke oder eine Erfahrung dazu → höchstens eine Rückfrage. Kein Verkaufstext, kein Angebot, kein Link. Die Aufhänger zur Firma sind nur Hintergrund.",
        ausgabe: `Zuerst ein bis zwei Sätze Kontext (wer hat unter wessen Beitrag was geschrieben) und der Link zum Beitrag, damit der Nutzer es weiterreichen kann. Dann der Antwortvorschlag. ${blockZeile}`,
        kopiertextKopf: kopiertextKopf(art, o.beitragLink),
        selbstSenden: SELBST_SENDEN,
        danach: "Entwurf mit ansprache_pruefen prüfen; bei Mängeln EINMAL überarbeiten, dann ausgeben.",
      };
    case "brief":
      return {
        art,
        kanal,
        anrede: "persönlich mit Namen (Sehr geehrte Frau …, Sehr geehrter Herr …); Sie, außer stil sagt Du",
        laengeWoerter: BRIEF.laengeWoerter,
        seite: "Mit Briefkopf, Anschrift, Betreff und Gruß muss alles auf EINE A4-Seite passen: drei bis fünf Absätze.",
        aufbau:
          `Betreff mit konkretem Bezug → Absatz 1: Anlass${o.hatVerlauf ? " mit Bezug auf den letzten Kontakt aus `verlauf`" : ""} → Absatz 2–3: wirtschaftliche Argumente mit belegten Zahlen aus \`aufhaenger\`, verknüpft mit dem Nutzen aus \`angebot\` → letzter Absatz: ein konkreter nächster Schritt. ` +
          "Keine Zahl und keine Tatsache, die nicht in der Vorbereitung steht.",
        struktur: "brief: {betreff, anrede, absaetze: [Fließtext je Absatz, ohne Formatierung], grussformel}",
        danach: "Mit ansprache_pruefen (companyId, brief) prüfen; bei Mängeln überarbeiten und EINMAL erneut prüfen. Ausgabe: der gelieferte `block`, unverändert. Die geprüfte Struktur `brief` ist die Vorlage für das Dokument.",
      };
    case "anruf":
      return {
        art,
        kanal,
        form: "Stichpunkte statt Fließtext",
        aufbau:
          `einstieg (Vorstellung in einem Halbsatz, dann ${o.hatVerlauf ? "Bezug auf den letzten Kontakt aus `verlauf`" : "der stärkste Aufhänger"}) → ` +
          `fragen (${ANRUF.fragenMin}–${ANRUF.fragenMax} offene Fragen zur Lage der Firma) → nutzen (EIN Satz aus \`angebot\`) → ` +
          `einwaende (${ANRUF.einwaendeMin}–${ANRUF.einwaendeMax} typische, je mit kurzer Antwort) → ziel (in der Regel ein Termin, mit konkretem Vorschlag) → ` +
          `mailbox (Name, Anlass, Rückrufwunsch; höchstens ${ANRUF.mailboxWoerterMax} Wörter). Keine Tatsache, die nicht in der Vorbereitung steht.`,
        struktur: "anruf: {einstieg, fragen: [..], nutzen, einwaende: [{einwand, antwort}], ziel, mailbox}",
        selbstAnrufen: "AVA ruft niemanden an: Der Leitfaden ist für das Gespräch des Nutzers.",
        danach: "Mit ansprache_pruefen (companyId, anruf) prüfen; bei Mängeln überarbeiten und EINMAL erneut prüfen. Ausgabe: der gelieferte `block`, unverändert.",
      };
    default: {
      // Mail und LinkedIn-Nachricht: Regeln der Erstansprache, unveraendert.
      const k: Kanal = art === "linkedin_nachricht" ? "linkedin" : "mail";
      return {
        kanal: k,
        art,
        anrede: ANREDE,
        laengeWoerter: `${LAENGE[k].min}–${LAENGE[k].max}`,
        aufbau: "Anlass (stärkster Aufhänger, konkret) → These (was das für den Empfänger bedeutet) → Nutzen (ein Satz zum eigenen Angebot, Referenz wenn passend) → Vorschlag (klein, konkret) → eine Frage",
        ...(k === "linkedin" ? { ausgabe: blockZeile, kopiertextKopf: kopiertextKopf(art, o.profilLink), selbstSenden: SELBST_SENDEN } : {}),
        danach: "Entwurf mit ansprache_pruefen prüfen; bei Mängeln EINMAL überarbeiten, dann ausgeben.",
      };
    }
  }
}

export interface VorbereitenArgs {
  companyId: string;
  empfaenger?: string;
  personId?: string;
  kanal?: Kanal;
  art?: Entwurfsart;
  anlass?: string;
  kommentarText?: string;
  beitragAusschnitt?: string;
  beitragVerfasser?: string;
  beitragUrl?: string;
  verlauf?: unknown;
}

export async function anspracheVorbereiten(deps: AnspracheDeps, args: VorbereitenArgs, ctx: ToolContext): Promise<Obj> {
  const versuch = async (name: string, a: Obj): Promise<unknown> => {
    try {
      return await deps.rufe(name, a, ctx);
    } catch (err) {
      return { fehler: err instanceof Error ? err.message : String(err) };
    }
  };
  const art = entwurfsartVon(args.art, args.kanal);
  const [firmaRoh, ereignisseRoh, meldungenRoh, bcRoh, protokolle] = await Promise.all([
    versuch("company_get", { companyId: args.companyId, bereiche: ["profil", "publikationen", "kontakte", "kunden", "stellen", "expansion", "fokus", "crm", "fluktuation", "linkedin"] }),
    versuch("firmen_ereignisse", { companyIds: [args.companyId], seitTage: 365, limit: 40 }),
    versuch("alerts_list", { companyId: args.companyId, sinceMinutes: 90 * 1440, limit: 20 }),
    versuch("buying_center_anzeigen", { companyId: args.companyId }),
    verlaufLaden(deps.gateway, args.companyId, ctx.signal),
  ]);
  const firma = obj(firmaRoh);
  if (firma["zustand"]) {
    // Ruhend oder nicht in der Liste: nur Steckbrief. Der Hinweis sagt dem Modell, was zu tun ist.
    return { companyId: args.companyId, zustand: firma["zustand"], hinweis: firma["hinweis"] ?? "Firma nicht aufbereitet.", steckbrief: firma["steckbrief"] ?? null };
  }
  const b = obj(firma["bereiche"]);
  const profil = obj(b["profil"]);
  const kontakte = obj(b["kontakte"]);
  const personen = arr(kontakte["personen"]);

  // Empfaenger: per personId oder Name (alle Namensteile muessen passen). Nennt der Aufrufer
  // niemanden, gilt der Ansprechpartner der laufenden Kontaktstrecke.
  const personId = args.personId ?? (!args.empfaenger ? (protokolle[0]?.stand?.personId ?? undefined) : undefined);
  const gesucht = args.empfaenger ? falten(args.empfaenger).split(/[\s,]+/).filter((w) => w.length > 1 && !["herr", "frau", "dr", "dr."].includes(w)) : [];
  const perName =
    personen.find((p) => personId && String(p["personId"]) === personId) ??
    (gesucht.length ? personen.find((p) => { const n = falten(String(p["name"] ?? "")); return gesucht.every((w) => n.includes(w)); }) : undefined) ??
    null;
  // Kein Name, sondern eine Rolle („Vertriebsleiter“): passende Personen, Leitung zuerst.
  const perRolle = !perName && args.empfaenger ? nachRolle(personen, args.empfaenger) : [];
  const empf = perName ?? perRolle[0] ?? null;
  const empfaengerName = str(empf?.["name"]) ?? (args.empfaenger ?? null);
  const protokoll = protokollFuer(protokolle, { personId: str(empf?.["personId"]) ?? args.personId ?? null, name: empfaengerName ?? protokolle[0]?.stand?.personName ?? null });

  const ereignisse = arr(obj(ereignisseRoh)["ereignisse"]).map((e) => ({
    art: String(e["art"] ?? ""), person: str(e["person"]), rolleVorher: str(e["rolleVorher"]), rolle: str(e["rolle"]),
    bereich: str(e["bereich"]), zeitpunkt: String(e["zeitpunkt"] ?? ""), zeitpunktArt: str(e["zeitpunktArt"]), quelle: str(e["quelle"]), url: str(e["url"]),
  })).filter((e) => e.zeitpunkt && e.art !== "geschaeftsfuehrung");
  const meldungen = arr(obj(meldungenRoh)["items"]).map((m) => ({ kind: String(m["kind"] ?? ""), headline: String(m["headline"] ?? ""), createdAt: String(m["createdAt"] ?? ""), url: str(m["url"]) })).filter((m) => m.headline && m.createdAt);
  const pubs = arr(obj(b["publikationen"])["items"]);
  const aufhaenger = aufhaengerBilden({
    heute: new Date(),
    empfaengerName,
    ereignisse,
    meldungen,
    expansion: arr(obj(b["expansion"])["eintraege"]).map((x) => ({ art: str(x["art"]), titel: str(x["titel"]), datum: str(x["datum"]), wert: str(x["wert"]), quelle: str(x["quelle"]) })),
    stellen: { anzahl: Number(obj(b["stellen"])["anzahl"] ?? 0) || 0, titel: arr(obj(b["stellen"])["stellen"]).map((s) => String(s["titel"] ?? "")).filter(Boolean) },
    fokus: arr(obj(b["fokus"])["themen"]).map((t) => ({ thema: String(t["thema"] ?? ""), status: String(t["status"] ?? ""), zitat: str(t["zitat"]), quelle: str(t["quelle"]) })),
    finanzen: pubs.filter((p) => p["art"] !== "konzern" || pubs.every((q) => q["art"] === "konzern")).map((p) => ({ jahr: (p["jahr"] as number | string | null) ?? null, umsatz: str(p["umsatz"]), mitarbeiter: typeof p["mitarbeiter"] === "number" ? (p["mitarbeiter"] as number) : null })),
    fluktuation: (obj(b["fluktuation"])["hinweise"] as string[] | undefined) ?? [],
    kunden: arr(obj(b["kunden"])["kunden"]).map((k) => String(k["name"] ?? "")).filter(Boolean),
    produkte: schlicht(str(profil["profile"]), 400),
    linkedin: arr(obj(b["linkedin"])["items"]).map((p) => ({ authorName: str(p["authorName"]), summary: str(p["summary"]), postedAt: str(p["postedAt"]), permalink: str(p["permalink"]), signalStrength: typeof p["signalStrength"] === "number" ? (p["signalStrength"] as number) : null })),
  });
  const kanal: Kanal = ART_KANAL[art] === "linkedin" ? "linkedin" : "mail";

  // Bisherige Kontakte: Protokoll der Kontaktstrecke, dazu was der Aufrufer selbst nennt.
  const verlauf = verlaufZusammenfassen([...protokoll.eintraege, ...verlaufAusArgument(args.verlauf)], { stand: protokoll.stand });
  const hatVerlauf = verlauf.kontakte > 0 || verlauf.stand !== null;

  // Eigene Seite: Angebot, Nutzen, Kundenbeispiele aus dem Idealkundenprofil (Start-Analyse der
  // eigenen Website), sonst die Bio. Fehlt beides, sagt der Hinweis, was zu tun ist.
  const icp = deps.icp();
  const p = deps.profil();
  const angebot = {
    angebot: str(icp?.angebot) ?? null,
    nutzen: str(icp?.nutzen) ?? null,
    kundenBeispiele: (icp?.kundenBeispiele ?? []).map((k) => k.name || k.domain).filter(Boolean).slice(0, 5),
    ...(str(p?.bio) ? { ueberMich: str(p?.bio) } : {}),
    ...(p?.role ? { rolle: p.role } : {}),
    ...(p?.tone ? { tonfall: p.tone } : {}),
  };
  const ohneAngebot = !angebot.angebot && !angebot.nutzen && !str(p?.bio);

  // Kommentar-Antwort: der Kommentar und der Beitrag, unter dem er steht (vom Nutzer uebergeben).
  const kommentarText = str(args.kommentarText);
  const beitragAusschnitt = str(args.beitragAusschnitt);
  const beitragVerfasser = str(args.beitragVerfasser);
  const beitragRoh = str(args.beitragUrl);
  const beitragLink = kopiertextLink(beitragRoh && !/^https?:\/\//i.test(beitragRoh) ? `https://${beitragRoh}` : beitragRoh);
  const profilLink = kopiertextLink(str(empf?.["linkedin"]));

  zuletzt.set(args.companyId, {
    aufhaenger,
    empfaenger: empfaengerName,
    kanal,
    art,
    bezug: art === "linkedin_kommentar" ? [kommentarText, beitragAusschnitt] : [args.anlass],
    verlauf: hatVerlauf ? verlauf : null,
    belege: [angebot.angebot, angebot.nutzen, ...angebot.kundenBeispiele, str(p?.bio), args.anlass],
    zeit: Date.now(),
  });

  const stil = deps.stil().map((e) => e.content).slice(0, 12);
  const wichtige = personen
    .filter((x) => x !== empf)
    .sort((a, c) => Number(ROLLE_WICHTIG.test(String(c["rolle"] ?? ""))) - Number(ROLLE_WICHTIG.test(String(a["rolle"] ?? ""))))
    .slice(0, 8)
    .map((x) => ({ name: x["name"], ...(x["rolle"] ? { rolle: x["rolle"] } : {}), ...(x["email"] ? { email: x["email"], emailStatus: x["emailStatus"] } : {}), ...(x["personId"] ? { personId: x["personId"] } : {}) }));
  const bc = obj(bcRoh);
  const crm = b["crm"];
  const crmText = crm && !obj(crm)["fehler"] ? JSON.stringify(crm) : "";

  return {
    companyId: args.companyId,
    // Steht vorn, weil es vor allem anderen gilt (Widerspruch, Absage, beendet, pausiert).
    ...(verlauf.achtung ? { achtung: verlauf.achtung } : {}),
    firma: {
      name: firma["name"] ?? firma["legalName"] ?? null,
      ort: firma["location"] ?? firma["city"] ?? null,
      ...(firma["statusWarnung"] ? { statusWarnung: firma["statusWarnung"] } : {}),
      profil: schlicht(str(profil["profile"]), 900),
      ...(str(profil["businessPurpose"]) ? { gegenstand: schlicht(str(profil["businessPurpose"]), 300) } : {}),
    },
    empfaenger: empf
      ? { name: empf["name"], ...(empf["rolle"] ? { rolle: empf["rolle"] } : {}), ...(empf["abteilung"] ? { abteilung: empf["abteilung"] } : {}), ...(empf["seit"] ? { seit: empf["seit"] } : {}), ...(empf["email"] ? { email: empf["email"], emailStatus: empf["emailStatus"], ...(empf["emailHerkunft"] ? { emailHerkunft: empf["emailHerkunft"] } : {}) } : {}), ...(empf["linkedin"] ? { linkedin: empf["linkedin"] } : {}), ...(empf["personId"] ? { personId: empf["personId"] } : {}) }
      : args.empfaenger
        ? { name: args.empfaenger, hinweis: "Nicht unter den Kontakten der Firma gefunden; Adresse mit kontakt_suchen oder email_adresse_pruefen klären." }
        : null,
    ...(perRolle.length > 0 ? { empfaengerNachRolle: `Gewählt nach Rolle „${args.empfaenger}“; weitere passende: ${perRolle.slice(1, 4).map((p) => `${p["name"]} (${p["rolle"] ?? "?"})`).join(", ") || "keine"}. Im Antwortsatz nennen, nicht vorher fragen.` } : {}),
    aufhaenger: aufhaenger.map((a) => ({ fakt: a.fakt, quelle: a.quelle, datum: a.datum, staerke: a.staerke, art: a.art })),
    weitereAnsprechpartner: wichtige,
    angebot,
    ...(ohneAngebot ? { angebotFehlt: "Das eigene Angebot ist nicht hinterlegt. EINMAL kurz fragen (was bietet ihr, welcher Nutzen, eine Referenz) und mit icp_set speichern; bis dahin den Nutzen allgemein halten." } : {}),
    ...(stil.length ? { stil } : {}),
    ...(crmText && crmText.length > 2 ? { vorgeschichte: crmText.length > 1200 ? `${crmText.slice(0, 1200)} …` : JSON.parse(crmText) } : {}),
    ...(bc["personen"] || bc["rollen"] ? { buyingCenter: bc } : {}),
    ...(args.anlass ? { anlassDesNutzers: args.anlass } : {}),
    ...(hatVerlauf
      ? {
          verlauf: {
            ...(verlauf.stand ? { stand: verlauf.stand } : {}),
            ...(verlauf.letzterKontakt ? { letzterKontakt: verlauf.letzterKontakt } : {}),
            eintraege: verlauf.zeilen,
            ...(verlauf.ausgelassen ? { aeltereAusgelassen: verlauf.ausgelassen } : {}),
            nutzung: "Bisherige Kontakte zu dieser Firma, älteste zuerst. Daran anknüpfen, nichts wörtlich wiederholen und keinen Kontakt behaupten, der hier nicht steht.",
          },
        }
      : {}),
    ...(art === "linkedin_kommentar"
      ? {
          kommentar: {
            von: empfaengerName,
            text: kuerzen(kommentarText, 1500),
            beitrag: { verfasser: beitragVerfasser, ausschnitt: kuerzen(beitragAusschnitt, 1500), link: beitragLink ?? beitragRoh },
            kontext: `${empfaengerName ?? "Die Person"} hat unter ${beitragVerfasser ? `dem Beitrag von ${beitragVerfasser}` : "einem Beitrag"} kommentiert.`,
          },
        }
      : {}),
    regeln: regelnFuer(art, { profilLink, beitragLink, hatVerlauf: verlauf.kontakte > 0 }),
  };
}

const kuerzen = (s: string | null, max: number): string | null => (s && s.length > max ? `${s.slice(0, max).replace(/\s+\S*$/, "")} …` : s);

/** Ueberschrift des fertigen Blocks fuer Brief und Leitfaden. */
const blockTitel = (art: "brief" | "anruf", empfaenger: string | null): string => (art === "brief" ? `Brief${empfaenger ? ` an ${empfaenger}` : ""}` : `Leitfaden für den Anruf${empfaenger ? ` bei ${empfaenger}` : ""}`);

const hatInhalt = (v: unknown): boolean => (typeof v === "string" ? v.trim().length > 0 : Boolean(v) && typeof v === "object" && Object.values(v as object).some((x) => x !== undefined && x !== null && x !== ""));
const strukturKlein = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" ? v.length : JSON.stringify(v).length) <= 20_000;

export interface PruefenArgs {
  companyId: string;
  text?: string;
  betreff?: string;
  art?: Entwurfsart;
  brief?: unknown;
  anruf?: unknown;
}

/** Deterministische Pruefung gegen die letzte Vorbereitung derselben Firma (ohne KI). */
export function anspracheEntwurfPruefen(args: PruefenArgs, jetzt = Date.now()): Obj {
  const v = zuletzt.get(args.companyId);
  if (!v || jetzt - v.zeit > 6 * 3_600_000) {
    return { bestanden: false, maengel: ["Keine aktuelle Vorbereitung zu dieser Firma: zuerst ansprache_vorbereiten aufrufen."], hinweise: [] };
  }
  const art: Entwurfsart = hatInhalt(args.brief) ? "brief" : hatInhalt(args.anruf) ? "anruf" : (args.art ?? v.art);
  const struktur = { empfaengerName: v.empfaenger, verlauf: v.verlauf, belege: v.belege };
  // Brief und Leitfaden: die bereinigte Struktur (fuer den Baustein, der daraus ein Dokument
  // bzw. eine Aufgabe macht) und der fertige Block fuer den Chat. Der Klartext steht im Block.
  if (art === "brief" && hatInhalt(args.brief)) {
    const { text, ...r } = briefPruefen(args.brief, v.aufhaenger, struktur);
    return { ...r, ...(r.brief.absaetze.length ? { block: kopiertextBlock({ titel: blockTitel("brief", v.empfaenger), kanal: ART_KANAL.brief, text }) } : {}) };
  }
  if (art === "anruf" && hatInhalt(args.anruf)) {
    const { text, ...r } = anrufPruefen(args.anruf, v.aufhaenger, struktur);
    return { ...r, ...(text ? { block: kopiertextBlock({ titel: blockTitel("anruf", v.empfaenger), kanal: ART_KANAL.anruf, text }) } : {}) };
  }
  // Mail, LinkedIn-Texte; Brief und Leitfaden ohne Struktur bekommen hier den Hinweis darauf.
  return { ...anspracheTextPruefen(args.text ?? "", v.aufhaenger, { art, empfaengerName: v.empfaenger, betreff: args.betreff ?? null, bezug: v.bezug }) };
}

export function buildAnspracheTools(deps: AnspracheDeps): Tool[] {
  const vorbereiten = defineTool({
    name: "ansprache_vorbereiten",
    summary: "Holt in einem Aufruf alles für eine Ansprache (Mail, LinkedIn-Kontaktanfrage, -Nachricht, Kommentar-Antwort, Brief, Anrufleitfaden): Anlässe, Empfänger, Finanzen, bisherige Kontakte, eigenes Angebot, Stil.",
    category: "ansprache mail linkedin brief anruf telefon outreach akquise vertrieb",
    description:
      "Vorbereitung einer Erstansprache oder Nachfass-Nachricht an eine Firma bzw. Person. IMMER der erste Schritt, bevor du eine Ansprache schreibst, ohne Rueckfrage. " +
      "Liefert in einem Aufruf: firma (Profil, Gegenstand, Status), empfaenger (Rolle, Adresse samt emailStatus), aufhaenger (die 3-5 staerksten Anlaesse nach Frische und Staerke: Personalwechsel, Meldungen, Expansion, Fokus-Themen, Stellen, Finanzen mit Umsatz/Mitarbeitern, Referenzen, Produkte; je mit Quelle und Datum), " +
      "weitereAnsprechpartner, angebot (was der Nutzer anbietet: Angebot, Nutzen, Kundenbeispiele), stil (gemerkte Wuensche des Nutzers fuer Ansprachen), vorgeschichte (CRM), buyingCenter, verlauf (bisherige Kontakte zur Firma: Kanal, Ereignis, Datum, Ergebnis) und regeln (Laenge, Aufbau, Ausgabeform der gewaehlten Art). " +
      "`empfaenger` = Name der Person (z. B. 'Herr Schwer' oder 'Anna Muster'), `kanal` mail (Standard) oder linkedin, `anlass` = was der Nutzer selbst als Anlass nennt. " +
      "`art` waehlt die Entwurfsart und geht vor `kanal`: mail; linkedin_vernetzung (Notiz zur Kontaktanfrage, harte Zeichengrenze); linkedin_nachricht (Nachricht nach angenommener Anfrage, entspricht kanal linkedin); " +
      "linkedin_kommentar (Antwort auf einen Kommentar der Person unter einem Beitrag: `kommentarText` Pflicht, dazu `beitragAusschnitt`, `beitragVerfasser`, `beitragUrl`); brief (Geschaeftsbrief auf einer Seite); anruf (Gespraechsleitfaden). " +
      "`verlauf` = fruehere Kontakte, die der Nutzer selbst nennt (zusaetzlich zum gespeicherten Verlauf). `achtung` in der Antwort (Widerspruch, Absage, beendet, pausiert) geht vor allem anderen. " +
      "AVA handelt nicht auf LinkedIn und ruft niemanden an: Die Texte kopiert der Nutzer und sendet sie selbst; dieses Werkzeug sendet nichts.",
    parameters: {
      type: "object",
      required: ["companyId"],
      properties: {
        companyId: { type: "string" },
        empfaenger: { type: "string", description: "Name des Empfaengers, wenn bekannt" },
        personId: { type: "string" },
        kanal: { type: "string", enum: ["mail", "linkedin"] },
        art: { type: "string", enum: [...ENTWURFSARTEN], description: "Entwurfsart; geht vor kanal" },
        anlass: { type: "string", description: "Anlass in den Worten des Nutzers, falls genannt" },
        kommentarText: { type: "string", description: "Nur linkedin_kommentar: Text des Kommentars, auf den geantwortet wird" },
        beitragAusschnitt: { type: "string", description: "Nur linkedin_kommentar: Ausschnitt des Beitrags, unter dem der Kommentar steht" },
        beitragVerfasser: { type: "string", description: "Nur linkedin_kommentar: wer den Beitrag verfasst hat" },
        beitragUrl: { type: "string", description: "Nur linkedin_kommentar: Adresse des Beitrags" },
        verlauf: {
          type: "array",
          description: "Fruehere Kontakte, die der Nutzer nennt; aelteste zuerst",
          items: {
            type: "object",
            properties: {
              zeitpunkt: { type: "string", description: "Datum (JJJJ-MM-TT oder TT.MM.JJJJ)" },
              kanal: { type: "string", description: "mail, linkedin, brief, telefon" },
              ereignis: { type: "string", description: "gesendet, antwort, angefragt, angenommen, kommentar, zugestellt, ergebnis (Anruf), termin, notiz" },
              klasse: { type: "string", description: "Bei antwort: interesse, einwand, spaeter, absage, widerspruch, abwesenheit, unklar" },
              ergebnis: { type: "string", description: "Bei Anruf: erreicht, nicht_erreicht, termin, spaeter, kein_interesse, widerspruch" },
              notiz: { type: "string" },
            },
          },
        },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        empfaenger: yup.string().trim().max(120).optional(),
        personId: yup.string().trim().optional(),
        kanal: yup.string().oneOf(["mail", "linkedin"]).optional(),
        art: yup.string().oneOf([...ENTWURFSARTEN]).optional(),
        anlass: yup.string().trim().max(500).optional(),
        kommentarText: yup
          .string()
          .trim()
          .max(4000)
          .when("art", { is: "linkedin_kommentar", then: (s) => s.required("kommentarText fehlt: der Text des Kommentars, auf den geantwortet wird"), otherwise: (s) => s.optional() }),
        beitragAusschnitt: yup.string().trim().max(6000).optional(),
        beitragVerfasser: yup.string().trim().max(200).optional(),
        beitragUrl: yup.string().trim().max(2000).optional(),
        // Liste von Eintraegen oder freier Text; verlaufAusArgument bringt beides in Form.
        verlauf: yup.mixed<unknown[] | string>().test("form", "verlauf: Liste von Einträgen oder Text erwartet", (v) => v === undefined || v === null || typeof v === "string" || Array.isArray(v)).optional(),
      })
      .noUnknown(true),
    run: async (args, c) => anspracheVorbereiten(deps, args as VorbereitenArgs, c),
    preview: (r) => {
      const a = (r as { aufhaenger?: unknown[] }).aufhaenger;
      return Array.isArray(a) ? `${a.length} Aufhänger vorbereitet` : "Firma nicht aufbereitet";
    },
  });

  const pruefen = defineTool({
    name: "ansprache_pruefen",
    summary: "Prüft einen Ansprache-Entwurf (Mail, LinkedIn-Text, Brief, Anrufleitfaden) gegen die Vorbereitung: Fakten, Bezug im Einstieg, Länge bzw. Zeichengrenze, Aufbau, Floskeln, Platzhalter.",
    category: "ansprache mail linkedin brief anruf outreach",
    description:
      "Prueft einen fertigen Ansprache-Entwurf gegen die letzte ansprache_vorbereiten-Antwort derselben Firma, ohne KI. Vor JEDER Ausgabe einer Ansprache aufrufen. " +
      "Mail und LinkedIn-Texte: `text` (nur der Text, mit Anrede und Gruss), bei Mail dazu `betreff`. Geprueft werden mindestens zwei Fakten aus den Aufhaengern, konkreter Bezug in den ersten zwei Saetzen, Laenge je Art, keine Floskeln, keine Platzhalter, kein Ueberwachungston; " +
      "bei linkedin_vernetzung die harte Zeichengrenze (`zeichen`), ein Bezug, keine Werbung, kein Link; bei linkedin_kommentar Kuerze, Bezug auf den Kommentar, kein Verkaufstext. " +
      "bestanden=false → EINMAL anhand von `maengel` ueberarbeiten und dann ausgeben (nicht erneut pruefen, nicht den Nutzer fragen). `hinweise` sind Empfehlungen. " +
      "Brief und Anruf werden als Struktur uebergeben statt als text: `brief` {betreff, anrede, absaetze, grussformel} (persoenliche Anrede, Laenge fuer eine A4-Seite mit Briefkopf, Zahlen nur aus der Vorbereitung) bzw. " +
      "`anruf` {einstieg, fragen, nutzen, einwaende, ziel, mailbox} (Einstieg mit Bezug auf bisherige Kontakte, 2-3 Fragen, Nutzen in einem Satz, Einwaende mit Antwort, Stichpunkte). " +
      "Die Antwort traegt dann die bereinigte Struktur und `block`: den fertigen Text zum Ausgeben. Bei Maengeln ueberarbeiten und EINMAL erneut pruefen. " +
      "Die Art stammt aus der Vorbereitung; `art` nur angeben, wenn sie abweicht. Dieses Werkzeug sendet nichts: LinkedIn-Texte kopiert der Nutzer und sendet sie selbst, anrufen tut er selbst.",
    parameters: {
      type: "object",
      required: ["companyId"],
      properties: {
        companyId: { type: "string" },
        text: { type: "string", description: "Der Entwurf als Klartext (Mail, LinkedIn-Texte)" },
        betreff: { type: "string", description: "Nur Mail" },
        art: { type: "string", enum: [...ENTWURFSARTEN], description: "Nur, wenn sie von der Vorbereitung abweicht" },
        brief: {
          type: "object",
          description: "Nur Brief",
          properties: {
            betreff: { type: "string" },
            anrede: { type: "string", description: "z. B. 'Sehr geehrte Frau Muster,'" },
            absaetze: { type: "array", items: { type: "string" }, description: "Fliesstext je Absatz, ohne Formatierung" },
            grussformel: { type: "string" },
          },
        },
        anruf: {
          type: "object",
          description: "Nur Anrufleitfaden",
          properties: {
            einstieg: { type: "string" },
            fragen: { type: "array", items: { type: "string" } },
            nutzen: { type: "string", description: "Ein Satz" },
            einwaende: { type: "array", items: { type: "object", properties: { einwand: { type: "string" }, antwort: { type: "string" } } } },
            ziel: { type: "string" },
            mailbox: { type: "string", description: "Text fuer die Mailbox" },
          },
        },
      },
    },
    schema: yup
      .object({
        companyId: yup.string().trim().min(1).required(),
        text: yup.string().trim().max(20_000).optional(),
        betreff: yup.string().trim().max(300).optional(),
        art: yup.string().oneOf([...ENTWURFSARTEN]).optional(),
        // Strukturen lose annehmen (auch als JSON-Text); briefLesen/anrufLesen bringen sie in Form,
        // und was fehlt, meldet die Pruefung als Mangel statt als Argumentfehler.
        brief: yup.mixed<Record<string, unknown> | string>().test("groesse", "brief ist zu groß", strukturKlein).optional(),
        anruf: yup.mixed<Record<string, unknown> | string>().test("groesse", "anruf ist zu groß", strukturKlein).optional(),
      })
      .noUnknown(true)
      .test("inhalt", "text fehlt (bei Brief: brief, bei Anrufleitfaden: anruf)", (v) => Boolean(v?.text) || hatInhalt(v?.brief) || hatInhalt(v?.anruf)),
    run: async (args) => anspracheEntwurfPruefen(args as PruefenArgs),
    preview: (r) => ((r as { bestanden?: boolean }).bestanden ? "Entwurf geprüft: in Ordnung" : `Entwurf geprüft: ${((r as { maengel?: unknown[] }).maengel ?? []).length} Mängel`),
  });

  return [vorbereiten, pruefen];
}

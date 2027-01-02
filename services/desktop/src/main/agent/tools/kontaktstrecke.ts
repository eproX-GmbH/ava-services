// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): Chat-Werkzeuge fuer mehrstufige Ansprache
// je Lead. Allgemein gehalten: Stufen, Kanaele, Kriterien, Wartezeiten und Wirkungen sind
// Einstellung je Strecke. Schreibendes laeuft ueber confirmAction; Status und Sperren
// liegen im Gateway und gelten fuer die ganze Organisation.

import * as yup from "yup";
import { defineTool, userDeclined } from "../define-tool";
import type { GatewayClient } from "../gateway-client";
import type { Tool } from "../types";
import { StreckenClient, gatewayText, type StreckeEingabe } from "../../kontaktstrecke/client";
import { STATUS_TEXT, ereignisName, kanalName, klasseName, leadKurz, ohneAngabe, streckeErklaeren } from "../../kontaktstrecke/erklaeren";
import { wegeText, type LeadWege } from "../../kontaktstrecke/lead-wege";
import { leadsDerFirma, type StreckenLeadMitVerlauf } from "../../../shared/kontaktstrecke-ansicht";
import { eintragDerPerson } from "../../../shared/kontaktstrecke-person";
import { postanschrift } from "../../../shared/adresse";
import { namenTrennen } from "../../../shared/personen-name";
import { landAusCompanyId, type RegisterLand } from "../../../shared/register-land";
import { ANRUF_ERGEBNISSE, ANTWORT_KLASSEN, LEAD_STATUS, SPERR_ARTEN, STUFEN_BEDARF, WIRKUNGEN, type KontaktAktivitaet, type KontaktLead, type ZufuhrErgebnis, type Kontaktstrecke, type LeadStatus, type StreckenStufe } from "../../../shared/kontaktstrecke-types";
import { ablaeufeFuerStrecke, entwurfsart, heuteBerlin } from "../../kontaktstrecke/stufen-workflows";
import { DokumentAblage } from "../../dokument/ablage";
import { allgemeineRolle, argumenteAbbilden, feldFuer, rolleAufloesen } from "../../workflows/rollen";
import type { WerkzeugRollenArt } from "../../../shared/dienst-vorlagen";

const KURZNAME = /^[a-z0-9][a-z0-9_.-]*$/;
const DATUM = /^\d{4}-\d{2}-\d{2}$/;
const kurzname = () => yup.string().trim().max(40).matches(KURZNAME, "nur Kleinbuchstaben, Ziffern, Punkt, Binde- und Unterstrich");
const datum = () => yup.string().trim().matches(DATUM, "Datum als JJJJ-MM-TT");

const stufeSchema = yup.object({
  id: kurzname().required(),
  name: yup.string().trim().min(1).max(80).required(),
  kanal: kurzname().required(),
  ausfuehrung: yup.string().oneOf(["mensch", "ava"]).required(),
  nach: kurzname().nullable().defined(),
  warteTage: yup.number().integer().min(0).max(365).required(),
  warteArt: yup.string().oneOf(["arbeitstage", "kalendertage"]).optional(),
  ausloeser: kurzname().optional(),
  erledigtDurch: yup.array().of(kurzname().required()).max(10).optional(),
  braucht: yup.array().of(yup.string().oneOf([...STUFEN_BEDARF]).required()).max(4).optional(),
  optional: yup.boolean().optional(),
  ohneAngabe: yup.string().oneOf(["pruefliste", "auslassen", "warten"]).optional(),
  grundlagePflicht: yup.boolean().optional(),
  workflowId: yup.string().trim().max(80).optional(),
  dienstVorlageId: yup.string().trim().min(1).max(120).optional(),
  wiederholungen: yup.number().integer().min(0).max(10).optional(),
  wiederholungAbstand: yup.number().integer().min(1).max(60).optional(),
});

const kriteriumSchema = yup.object({
  id: kurzname().required(),
  feld: yup.string().trim().min(1).max(80).required(),
  vergleich: yup.string().oneOf(["gleich", "ungleich", "mindestens", "hoechstens", "groesser", "kleiner", "enthaelt", "enthaelt_nicht", "in", "nicht_in", "vorhanden"]).required(),
  wert: yup.mixed().optional(),
  muss: yup.boolean().required(),
  name: yup.string().trim().max(120).optional(),
});

const scoringSchema = yup.object({
  dimensionen: yup.array().of(yup.object({ id: kurzname().required(), name: yup.string().trim().min(1).max(80).required(), gewicht: yup.number().min(0).max(100).required(), formel: yup.string().trim().min(1).max(600).required() })).max(12).required(),
  mindestScore: yup.number().min(0).max(100).optional(),
});

/** So viele Leads nimmt ein Aufruf von strecke_lead_aufnehmen hoechstens auf. */
const LEADS_JE_AUFRUF = 100;

// Ein Workflow reicht Personen auch als blossen Namen oder mit `name` weiter; beides gilt.
const personSchema = yup
  .object({ personId: yup.string().trim().nullable().optional(), personName: yup.string().trim().max(160).nullable().optional(), name: yup.string().trim().max(160).nullable().optional() })
  .transform((v: unknown, roh: unknown) => (typeof roh === "string" ? { personName: roh } : v));

interface LeadEintrag {
  companyId: string;
  companyName: string | null;
  personId: string | null;
  personName: string | null;
  /** Personen verlangt, aber keine genannt. */
  unklar?: boolean;
}

interface LeadAusgang {
  companyId: string;
  firma?: string;
  person?: string;
  personId?: string;
  ausgang: "aufgenommen" | "uebernommen" | "schon_lead" | "bei_anderem_mitglied" | "gesperrt" | "ohne_person" | "fehler";
  leadId?: string;
  stand?: string;
  liegtBei?: string;
  sperre?: string;
  grund?: string;
}

const PERSON_FELD = { type: "string", description: "Name der Person, wenn bei der Firma mehrere Leads laufen" };

function fehler(err: unknown): { error: string } {
  return { error: gatewayText(err) };
}

function verlaufKurz(a: KontaktAktivitaet): Record<string, unknown> {
  return {
    wann: a.zeitpunkt.slice(0, 16).replace("T", " "),
    kanal: kanalName(a.kanal),
    ereignis: ereignisName(a.ereignis),
    ...(a.klasse ? { einordnung: klasseName(a.klasse) } : {}),
    ...(a.ergebnis ? { ergebnis: a.ergebnis.replace(/_/g, " ") } : {}),
    ...(a.stufe ? { stufe: a.stufe } : {}),
    ...(a.erfasstVon === "mitglied" ? { von: a.verfasser ?? "Mitglied" } : {}),
    ...(a.notiz ? { notiz: a.notiz.slice(0, 400) } : {}),
  };
}

export interface KontaktstreckeToolDeps {
  gateway: GatewayClient;
  /** Gespeicherte Kontaktwege zu Leads (dieselbe Zuordnung wie auf der Heute-Liste). */
  leadWege?: LeadWege;
  /** Nach Aenderungen an Sperren: Zwischenspeicher der Sperr-Abfrage leeren. */
  sperrenGeaendert?: () => void;
  /** Workflow-Dienst, um die Ablaeufe einer Strecke anzulegen. */
  getWorkflows?: () => import("../../workflows").WorkflowService | null;
  /** Gibt es das Werkzeug gerade (z. B. dokument_erzeugen, mail_entwurf_ablegen)? */
  werkzeugDa?: (name: string) => boolean;
  /** Alle Werkzeuge, um den verbundenen Dienst fuer eine Rolle zu finden (z. B. „Brief versenden“). */
  werkzeuge?: () => Tool[];
}

export function buildKontaktstreckeTools(deps: KontaktstreckeToolDeps): Tool[] {
  const client = new StreckenClient(deps.gateway);

  type LeadWahl = { leadId?: string; companyId?: string; person?: string };
  type NichtGefunden = { error: string; leads?: Array<Record<string, unknown>> };

  const wer = (l: KontaktLead): string => `${l.companyName ?? l.companyId}${l.personName ? `, ${l.personName}` : ""}`;

  /** Alle Leads zur Angabe: der genannte, der der genannten Person oder alle der Firma. */
  async function findeLeads(args: LeadWahl, signal: AbortSignal): Promise<StreckenLeadMitVerlauf[] | NichtGefunden> {
    if (args.leadId) return [await client.lead(args.leadId, signal)];
    if (!args.companyId) return { error: "companyId oder leadId angeben." };
    const r = await client.leadZuFirma(args.companyId, signal);
    const alle = leadsDerFirma(r);
    if (alle.length === 0) {
      if (r.vorhanden) return { error: `Diese Firma ist schon Lead von ${r.vorhanden.zustaendigName ?? "einem anderen Mitglied"} (${STATUS_TEXT[r.vorhanden.status]}). Damit niemand doppelt anspricht, bleibt sie dort.` };
      return { error: "Diese Firma ist in keiner Strecke. Mit strecke_lead_aufnehmen aufnehmen." };
    }
    if (!args.person) return alle;
    const x = eintragDerPerson(alle, { name: args.person }, (e) => e.lead);
    if (x) return [x];
    return { error: `Zu „${args.person}“ finde ich bei dieser Firma keinen eindeutigen Lead.`, leads: alle.map(auswahl) };
  }

  const auswahl = (x: StreckenLeadMitVerlauf): Record<string, unknown> => ({ leadId: x.lead.id, person: x.lead.personName ?? "ohne Ansprechpartner", stand: STATUS_TEXT[x.lead.status], ...(x.strecke ? { strecke: x.strecke.name } : {}) });

  /** Genau ein Lead; laufen bei der Firma mehrere Personen, muss klar sein, wer gemeint ist. */
  async function findeLead(args: LeadWahl, signal: AbortSignal): Promise<StreckenLeadMitVerlauf | NichtGefunden> {
    const r = await findeLeads(args, signal);
    if (!Array.isArray(r)) return r;
    if (r.length === 1) return r[0]!;
    return { error: "Bei dieser Firma laufen mehrere Personen als eigene Leads. Mit leadId oder person angeben, wer gemeint ist.", leads: r.map(auswahl) };
  }

  // Ablaeufe je Firma nennen nur die companyId. Hat die Firma mehrere Leads, kommt sie in einem
  // Takt entsprechend oft dran; der Reihe nach ist dann jede Person einmal an der Reihe.
  const zuletztDran = new Map<string, number>();
  let dranZaehler = 0;
  const reihum = (zweck: string, liste: StreckenLeadMitVerlauf[]): StreckenLeadMitVerlauf | null => {
    const wann = (x: StreckenLeadMitVerlauf): number => zuletztDran.get(`${zweck}:${x.lead.id}`) ?? 0;
    const x = liste.reduce<StreckenLeadMitVerlauf | null>((best, y) => (best === null || wann(y) < wann(best) ? y : best), null);
    if (x) zuletztDran.set(`${zweck}:${x.lead.id}`, ++dranZaehler);
    return x;
  };

  /** Der eigene Ablauf „Kandidaten nachfüllen“ dieser Strecke, solange er laeuft (nur, wenn er sonst nichts tut). */
  function nachfuellAblaeufe(streckeId: string): Array<{ id: string; name: string }> {
    const dienst = deps.getWorkflows?.() ?? null;
    if (!dienst) return [];
    return dienst.list().flatMap((w) => {
      const def = dienst.get(w.id);
      if (!def?.enabled) return [];
      const schritte = def.nodes.filter((n) => n.type !== "trigger");
      const nurNachfuellen = schritte.length > 0 && schritte.every((n) => n.parameters["tool"] === "strecke_kandidaten" && (n.parameters["args"] as { streckeId?: unknown } | undefined)?.streckeId === streckeId);
      return nurNachfuellen ? [{ id: def.id, name: def.name }] : [];
    });
  }

  function haltAn(ablaeufe: Array<{ id: string; name: string }>): string[] {
    const dienst = deps.getWorkflows?.() ?? null;
    return ablaeufe.filter((w) => dienst?.patch(w.id, { enabled: false })).map((w) => w.name);
  }

  const strecken = defineTool({
    name: "strecken",
    summary: "Überblick über die Kontaktstrecken: Schritte, Zahl der Leads je Stand, was heute fällig ist",
    category: "strecke",
    description:
      "Zeigt die Kontaktstrecken der Organisation (mehrstufige Ansprache je Lead über mehrere Kanäle, z. B. Mail, LinkedIn, Brief, Anruf): je Strecke die Schritte, das Tagesziel, die eigenen Leads nach Stand und was heute fällig ist. " +
      "Einstieg für alle Fragen wie „wo stehen meine Leads“, „was ist heute dran“, „wie läuft meine Akquise-Strecke“. Mit streckeId kommt zusätzlich die vollständige Einstellung der Strecke.",
    parameters: { type: "object", properties: { streckeId: { type: "string", description: "Nur diese Strecke, mit vollständiger Einstellung" } } },
    schema: yup.object({ streckeId: yup.string().trim().optional() }),
    run: async (args, c) => {
      try {
        const alle = await client.strecken(c.signal);
        const liste = args.streckeId ? alle.filter((s) => s.id === args.streckeId) : alle;
        if (liste.length === 0) return { anzahl: 0, strecken: [], hinweis: "Noch keine Strecke eingerichtet. Mit strecke_einrichten anlegen oder eine Vorlage über workflow_templates nutzen." };
        const [leads, faellig] = await Promise.all([client.leads({ limit: 500 }, c.signal), client.faellig({ limit: 500 }, c.signal)]);
        return {
          anzahl: liste.length,
          heute: faellig.heute,
          strecken: liste.map((s) => {
            const eigene = leads.items.filter((l) => l.streckeId === s.id);
            const jeStatus: Record<string, number> = {};
            for (const l of eigene) jeStatus[STATUS_TEXT[l.status]] = (jeStatus[STATUS_TEXT[l.status]] ?? 0) + 1;
            const dran = faellig.items.filter((f) => f.lead.streckeId === s.id);
            const jeStufe: Record<string, { vorbereiten: number; wartetAufDich: number }> = {};
            for (const f of dran) {
              const x = (jeStufe[f.stufe.name] ??= { vorbereiten: 0, wartetAufDich: 0 });
              if (f.zustand === "vorbereiten") x.vorbereiten++;
              else x.wartetAufDich++;
            }
            return {
              streckeId: s.id,
              name: s.name,
              aktiv: s.aktiv,
              tagesziel: s.tagesziel ?? null,
              neueLeads: s.zufuhr ? `eigene Suche: Registerfirmen im Umkreis von ${s.zufuhr.radiusKm} km um ${s.zufuhr.near}` : "keine eigene Suche; nur über einen Workflow oder von Hand (strecke_lead_aufnehmen)",
              schritte: s.stufen.map((st) => `${st.name} (${kanalName(st.kanal)})`),
              meineLeads: jeStatus,
              heuteFaellig: jeStufe,
              ...(args.streckeId
                ? { einstellung: { beschreibung: s.beschreibung ?? null, stufen: s.stufen, kriterien: s.kriterien, scoring: s.scoring ?? null, arbeitstage: s.arbeitstage, wirkungen: s.wirkungen ?? null, abwesenheitTage: s.abwesenheitTage ?? null, ansprechpartner: s.ansprechpartner ?? "register", zufuhr: s.zufuhr ?? null, optionen: s.optionen ?? {} } }
                : {}),
            };
          }),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.anzahl} Strecke(n)`),
  });

  const erklaeren = defineTool({
    name: "strecke_erklaeren",
    summary: "Erklärt eine Kontaktstrecke in Alltagssprache: was wann passiert, wer handelt, was Antworten bewirken",
    category: "strecke",
    description:
      "Liefert eine Erklärung der Strecke in Alltagssprache: Schritte mit Wartezeiten, wer was tut, Pflichtkriterien, Bewertung, was eine Antwort bewirkt, Tagesziel. Nach jedem strecke_einrichten von selbst aufrufen und dem Nutzer den Text zeigen.",
    parameters: { type: "object", properties: { streckeId: { type: "string" } }, required: ["streckeId"] },
    schema: yup.object({ streckeId: yup.string().trim().required() }),
    run: async (args, c) => {
      try {
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        return { streckeId: s.id, erklaerung: streckeErklaeren(s) };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "Erklärung erstellt"),
  });

  const einrichten = defineTool({
    name: "strecke_einrichten",
    summary: "Kontaktstrecke anlegen oder ändern: Schritte, Kanäle, Wartezeiten, Pflichtkriterien, Bewertung, Tagesziel",
    category: "strecke",
    description:
      "Legt eine Kontaktstrecke an oder ändert sie (mit streckeId). Eine Strecke ist frei aufgebaut: beliebig viele Schritte, jeder mit Kanal (mail, linkedin, brief, telefon oder ein eigener Kurzname), Vorgänger (nach; null = beginnt mit der Aufnahme; mehrere Schritte mit demselben Vorgänger laufen nebeneinander), Wartezeit (warteTage; Arbeitstage oder mit warteArt Kalendertage) und wer handelt " +
      "(ausfuehrung 'mensch' = AVA bereitet vor, der Mensch führt aus und bestätigt; 'ava' = AVA führt nach Freigabe genau dieser Fassung aus). Optional je Schritt: ausloeser (Ereignis im selben Kanal, das den Schritt fällig macht, z. B. 'angenommen'), erledigtDurch (Ereignisse, die ihn erledigen), braucht (email, linkedin, telefon, anschrift), ohneAngabe (was geschieht, wenn eine benötigte Angabe wie das LinkedIn-Profil fehlt: pruefliste = Standard, auslassen = weiter mit den folgenden Schritten, warten = der Lead bleibt an diesem Schritt, AVA sieht jeden Arbeitstag nach), grundlagePflicht (nur mit dokumentierter Kontaktgrundlage), wiederholungen, dienstVorlageId (Kennung eines Briefs, der beim Versanddienst angelegt ist; dann verschickt der Dienst diesen nach Freigabe, und AVA schreibt keinen eigenen; bei Versendio nötig, Kennung vom Nutzer erfragen). " +
      "Kriterien sind Regeln über Felder (feld, vergleich, wert, muss); welche Felder es gibt, zeigt strecke_felder. Scoring: Dimensionen mit Gewicht und Formel (Ergebnis 0 bis 1). wirkungen: was eine Antwortklasse bewirkt (nichts, stoppen, pausieren, verschieben, pruefliste); ein Widerspruch sperrt immer. " +
      "Beim Ändern (streckeId) nur angeben, was sich ändert; alles nicht Genannte bleibt. Listen wie stufen und kriterien dabei immer vollständig (vorher mit strecken und streckeId lesen). Für eine neue Strecke name und stufen angeben. " +
      "Sollen neue Leads nur aus einem Workflow oder von Hand kommen: zufuhr=null. Erst mit dem Nutzer klären, wie sein Ablauf läuft; nichts annehmen, was er nicht gesagt hat. Danach strecke_erklaeren aufrufen.",
    parameters: {
      type: "object",
      properties: {
        streckeId: { type: "string", description: "Zum Ändern; ohne = neue Strecke" },
        name: { type: "string" },
        beschreibung: { type: "string" },
        aktiv: { type: "boolean", description: "false = angehalten, nichts wird fällig" },
        stufen: {
          type: "array",
          description: "Schritte in Anzeige-Reihenfolge",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Kurzname, z. B. opener" },
              name: { type: "string" },
              kanal: { type: "string" },
              ausfuehrung: { type: "string", enum: ["mensch", "ava"] },
              nach: { type: ["string", "null"], description: "id des Vorgängers oder null" },
              warteTage: { type: "integer", description: "Tage nach dem Vorgänger" },
              warteArt: { type: "string", enum: ["arbeitstage", "kalendertage"], description: "Ohne Angabe Arbeitstage. Nennt der Nutzer eine Woche oder Kalendertage: kalendertage" },
              ausloeser: { type: "string" },
              erledigtDurch: { type: "array", items: { type: "string" } },
              braucht: { type: "array", items: { type: "string", enum: [...STUFEN_BEDARF] } },
              ohneAngabe: { type: "string", enum: ["pruefliste", "auslassen", "warten"] },
              optional: { type: "boolean", description: "Ältere Schreibweise für ohneAngabe 'auslassen'" },
              grundlagePflicht: { type: "boolean" },
              dienstVorlageId: { type: "string", description: "Kennung des beim ausführenden Dienst angelegten Briefs" },
              wiederholungen: { type: "integer" },
              wiederholungAbstand: { type: "integer" },
            },
            required: ["id", "name", "kanal", "ausfuehrung", "nach", "warteTage"],
          },
        },
        kriterien: { type: "array", items: { type: "object", properties: { id: { type: "string" }, feld: { type: "string" }, vergleich: { type: "string" }, wert: {}, muss: { type: "boolean" }, name: { type: "string" } }, required: ["id", "feld", "vergleich", "muss"] } },
        scoring: { type: "object", properties: { dimensionen: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, gewicht: { type: "number" }, formel: { type: "string" } } } }, mindestScore: { type: "number" } } },
        tagesziel: { type: ["integer", "null"], description: "Neue Leads je Arbeitstag; null = alle sofort" },
        arbeitstage: { type: "array", items: { type: "integer" }, description: "1 = Montag … 7 = Sonntag" },
        wirkungen: { type: "object", description: "{ einwand: 'nichts', … }" },
        abwesenheitTage: { type: ["integer", "null"] },
        ansprechpartner: {
          type: "string",
          enum: ["register", "kontakte"],
          description: "Woher die Ansprechpartner kommen. 'register' (Standard) = Personen des Registerblatts, also die Geschäftsführung. 'kontakte' = aktuelle Kontakte der Firma mit Position; dazu ein Kriterium auf person.position setzen (z. B. enthaelt 'Einkauf'). Kontakte gibt es erst, wenn die Firma vollständig aufbereitet ist.",
        },
        optionen: {
          type: "object",
          description: "Zuschaltbare Zusätze, Standard aus. annahmeHaeltAn=true: Nimmt die Person die Kontaktanfrage an (auch später noch), werden die offenen Schritte der anderen Kanäle (Brief, Anruf, …) für sie angehalten; Schritte im selben Kanal laufen weiter. linkedinBeobachten=true: Leads der laufenden Strecke kommen in die LinkedIn-Watchlist (neue Beiträge und Kommentare werden gemeldet) und beim Ende der Strecke wieder heraus. Das verursacht Kosten beim LinkedIn-Abruf und läuft nur mit gesetztem Monatslimit; nur einschalten, wenn der Nutzer es ausdrücklich will. Nicht Genanntes bleibt, wie es ist.",
          properties: { annahmeHaeltAn: { type: "boolean" }, linkedinBeobachten: { type: "boolean" } },
        },
        zufuhr: {
          type: ["object", "null"],
          description: "Woher neue Kandidaten kommen: { art: 'register', near: Ort, radiusKm, country: DE|AT|CH }. AVA sucht dann selbst Registerfirmen mit Sitz im Umkreis und nimmt so viele auf, wie für den Vorrat nötig sind. Nicht genannt = bleibt, wie sie ist; null = eigene Suche aus: Leads kommen dann nur über strecke_lead_aufnehmen, aus einem Workflow oder von Hand, und der Ablauf zum Nachfüllen wird angehalten.",
          properties: { art: { type: "string", enum: ["register"] }, near: { type: "string" }, radiusKm: { type: "number" }, country: { type: "string", enum: ["DE", "AT", "CH"] }, inPruefung: { type: "integer", description: "So viele sollen höchstens gleichzeitig in Prüfung stehen" } },
          required: ["art", "near"],
        },
      },
    },
    schema: yup.object({
      streckeId: yup.string().trim().optional(),
      name: yup.string().trim().min(2).max(80).optional(),
      beschreibung: yup.string().trim().max(600).nullable().optional(),
      aktiv: yup.boolean().optional(),
      stufen: yup.array().of(stufeSchema).min(1).max(20).optional(),
      kriterien: yup.array().of(kriteriumSchema).max(40).optional(),
      scoring: scoringSchema.nullable().default(undefined).optional(),
      tagesziel: yup.number().integer().min(1).max(500).nullable().optional(),
      arbeitstage: yup.array().of(yup.number().integer().min(1).max(7).required()).min(1).max(7).optional(),
      wirkungen: yup.object(Object.fromEntries(ANTWORT_KLASSEN.filter((k) => k !== "widerspruch").map((k) => [k, yup.string().oneOf([...WIRKUNGEN]).optional()]))).default(undefined).optional(),
      abwesenheitTage: yup.number().integer().min(1).max(60).nullable().optional(),
      ansprechpartner: yup.string().oneOf(["register", "kontakte"]).optional(),
      optionen: yup.object({ annahmeHaeltAn: yup.boolean().optional(), linkedinBeobachten: yup.boolean().optional() }).default(undefined).optional(),
      zufuhr: yup
        .object({
          art: yup.string().oneOf(["register"]).required(),
          near: yup.string().trim().min(2).max(80).required(),
          radiusKm: yup.number().min(1).max(200).default(30),
          country: yup.string().oneOf(["DE", "AT", "CH"]).default("DE"),
          inPruefung: yup.number().integer().min(1).max(300).optional(),
        })
        .nullable()
        .default(undefined)
        .optional(),
    }),
    run: async (args, c) => {
      const { streckeId, ...rest } = args;
      const neu = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as unknown as Partial<StreckeEingabe>;
      try {
        const alt = streckeId ? await client.strecke(streckeId, c.signal) : null;
        if (streckeId && !alt) return { error: "Strecke nicht gefunden." };
        if (!alt && (!neu.name || !neu.stufen)) return { error: "Für eine neue Strecke name und stufen angeben." };
        if (Object.keys(neu).length === 0) return { error: "Nichts zu ändern angegeben." };
        const eingabe: StreckeEingabe = {
          ...(alt
            ? { beschreibung: alt.beschreibung ?? null, aktiv: alt.aktiv, kriterien: alt.kriterien, scoring: alt.scoring ?? null, tagesziel: alt.tagesziel ?? null, arbeitstage: alt.arbeitstage, wirkungen: alt.wirkungen ?? null, abwesenheitTage: alt.abwesenheitTage ?? null }
            : {}),
          ...neu,
          name: neu.name ?? alt!.name,
          // Der Ablauf einer Stufe bleibt ihr zugeordnet, auch wenn die neue Fassung ihn nicht nennt.
          stufen: neu.stufen ? neu.stufen.map((st) => { const wf = st.workflowId ?? alt?.stufen.find((x) => x.id === st.id)?.workflowId; return wf ? { ...st, workflowId: wf } : st; }) : alt!.stufen,
        };
        const zufuhr = neu.zufuhr === undefined ? (alt?.zufuhr ?? null) : neu.zufuhr;
        const anzuhalten = alt && !zufuhr ? nachfuellAblaeufe(alt.id) : [];
        const zeilen = [
          neu.name && alt && neu.name !== alt.name ? `Neuer Name: ${neu.name}` : "",
          neu.stufen ? `Schritte: ${neu.stufen.map((x) => `${x.name} (${kanalName(x.kanal)})`).join(" → ")}` : "",
          neu.aktiv !== undefined && neu.aktiv !== alt?.aktiv ? (neu.aktiv ? "Die Strecke läuft." : "Die Strecke wird angehalten; nichts wird fällig.") : "",
          neu.tagesziel ? `Tagesziel: ${neu.tagesziel} neue Leads je Arbeitstag` : neu.tagesziel === null && alt?.tagesziel ? "Tagesziel: keines, geprüfte Leads gehen sofort in die Strecke" : "",
          neu.kriterien && (neu.kriterien.length > 0 || alt) ? `Kriterien: ${neu.kriterien.length}` : "",
          neu.scoring !== undefined && alt ? (neu.scoring ? "Bewertung: neu gefasst" : "Bewertung: keine") : "",
          neu.arbeitstage && alt ? `Arbeitstage: ${neu.arbeitstage.length} je Woche` : "",
          (neu.wirkungen !== undefined || neu.abwesenheitTage !== undefined) && alt ? "Wirkung von Antworten: geändert" : "",
          neu.ansprechpartner ? `Ansprechpartner: ${neu.ansprechpartner === "kontakte" ? "aus den Kontakten der Firma" : "Geschäftsführung laut Register"}` : "",
          neu.beschreibung !== undefined && alt ? "Beschreibung: geändert" : "",
          neu.zufuhr ? `Neue Kandidaten: Registerfirmen im Umkreis von ${neu.zufuhr.radiusKm} km um ${neu.zufuhr.near}` : neu.zufuhr === null ? "Neue Kandidaten: keine eigene Suche, nur über einen Workflow oder von Hand" : "",
          anzuhalten.length > 0 ? `Angehalten wird: ${anzuhalten.map((w) => `„${w.name}“`).join(", ")}` : "",
          neu.optionen?.annahmeHaeltAn ? "Kontaktanfrage angenommen: offene Schritte der anderen Kanäle werden angehalten" : neu.optionen?.annahmeHaeltAn === false && alt ? "Kontaktanfrage angenommen: die anderen Kanäle laufen weiter" : "",
          neu.optionen?.linkedinBeobachten ? "LinkedIn: Leads der laufenden Strecke werden beobachtet (Abrufkosten, nur mit Monatslimit)" : neu.optionen?.linkedinBeobachten === false && alt ? "LinkedIn: Leads werden nicht beobachtet" : "",
        ].filter(Boolean);
        const v = await c.ui.confirmAction(
          {
            kind: "mutating",
            prompt: `${alt ? "Strecke ändern" : "Strecke anlegen"}: „${alt?.name ?? eingabe.name}“${zeilen.length ? `\n\n${zeilen.join("\n")}` : ""}`,
            confirmValue: "ja",
            options: [{ value: "ja", label: alt ? "Ändern" : "Anlegen" }, { value: "nein", label: "Verwerfen" }],
          },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Strecke einrichten");
        const gespeichert = await client.speichere(alt?.id ?? null, eingabe, c.signal);
        const angehalten = haltAn(anzuhalten);
        return {
          streckeId: gespeichert.id,
          name: gespeichert.name,
          erklaerung: streckeErklaeren(gespeichert),
          ...(angehalten.length > 0 ? { angehalteneAblaeufe: angehalten } : {}),
          ...(alt && neu.zufuhr && !alt.zufuhr ? { hinweis: "Regelmäßig gesucht wird erst mit dem Ablauf dazu: strecke_ablaeufe_anlegen legt ihn an oder schaltet ihn wieder ein." } : {}),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "verworfen" : `Strecke „${r.name}“ gespeichert`),
  });

  const entfernen = defineTool({
    name: "strecke_entfernen",
    summary: "Kontaktstrecke entfernen; Leads und Verlauf bleiben erhalten, es wird nichts mehr fällig",
    category: "strecke",
    description: "Entfernt eine Strecke. Leads und Verlauf bleiben für Nachweis und Dubletten-Schutz erhalten, aber nichts wird mehr fällig. Zum Anhalten ohne Entfernen stattdessen strecke_einrichten mit aktiv=false.",
    parameters: { type: "object", properties: { streckeId: { type: "string" } }, required: ["streckeId"] },
    schema: yup.object({ streckeId: yup.string().trim().required() }),
    run: async (args, c) => {
      try {
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        const v = await c.ui.confirmAction(
          { kind: "destructive", prompt: `Strecke „${s.name}“ entfernen?\n\nLeads und Verlauf bleiben erhalten, aber es wird nichts mehr fällig.`, confirmValue: "ja", options: [{ value: "ja", label: "Entfernen" }, { value: "nein", label: "Abbrechen" }] },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Strecke entfernen");
        await client.entferne(s.id, c.signal);
        return { entfernt: true, name: s.name };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "abgebrochen" : "Strecke entfernt"),
  });

  const leads = defineTool({
    name: "strecke_leads",
    summary: "Leads einer Kontaktstrecke nach Stand (z. B. Prüfliste, in der Strecke, pausiert, gestoppt)",
    category: "strecke",
    description:
      "Listet Leads: standardmäßig die eigenen. status filtert (pruefung, pruefliste, ausgeschieden, bereit, aktiv, pausiert, gestoppt, abgeschlossen). mitglied='alle' zeigt die Leads aller Mitglieder (nur für Admins und Mitglieder mit Einsicht). Für die Prüfliste: status=['pruefliste'].",
    parameters: {
      type: "object",
      properties: {
        streckeId: { type: "string" },
        status: { type: "array", items: { type: "string", enum: [...LEAD_STATUS] } },
        mitglied: { type: "string", description: "ich (Standard), alle oder die Kennung eines Mitglieds" },
        kontaktwege: { type: "boolean", description: "true: zu jedem Lead die gespeicherten Kontaktwege (Telefon persönlich und Zentrale, E-Mail mit Prüfstand, LinkedIn). Liest nur, recherchiert nichts" },
        limit: { type: "integer", description: "Standard 50, höchstens 200" },
      },
    },
    schema: yup.object({
      streckeId: yup.string().trim().optional(),
      kontaktwege: yup.boolean().optional(),
      status: yup.array().of(yup.string().oneOf([...LEAD_STATUS]).required()).optional(),
      mitglied: yup.string().trim().optional(),
      limit: yup.number().integer().min(1).max(200).optional(),
    }),
    run: async (args, c) => {
      try {
        const [r, alle] = await Promise.all([
          client.leads({ ...(args.streckeId ? { streckeId: args.streckeId } : {}), ...(args.status ? { status: args.status as LeadStatus[] } : {}), ...(args.mitglied ? { mitglied: args.mitglied } : {}), limit: args.limit ?? 50 }, c.signal),
          client.strecken(c.signal),
        ]);
        const wege = args.kontaktwege && deps.leadWege ? await deps.leadWege.fuer(r.items) : null;
        return { gesamt: r.gesamt, gezeigt: r.items.length, leads: r.items.map((l) => ({ ...leadKurz(l, alle.find((s) => s.id === l.streckeId)), ...(wege ? { kontaktwege: wegeText(wege[l.id]) } : {}) })) };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.gezeigt} von ${r.gesamt} Leads`),
  });

  const lead = defineTool({
    name: "strecke_lead",
    summary: "Stand und vollständiger Verlauf eines Leads (alle Kontaktpunkte über alle Kanäle), dazu Prüfergebnis je Kriterium",
    category: "strecke",
    description:
      "Liefert zu einer Firma (companyId) oder einem Lead (leadId) den Stand in der Strecke, das Prüfergebnis je Kriterium mit Quelle und den vollständigen Verlauf über alle Kanäle (Entwürfe, Versand, Antworten mit Einordnung, LinkedIn, Briefe, Anrufe, Termine). Vor jedem Gesprächsleitfaden, Brief oder Nachfassen aufrufen. Laufen bei der Firma mehrere Personen mit je eigenem Lead, kommt mit companyId allein die Übersicht aller Personen; person oder leadId wählt eine aus.",
    parameters: { type: "object", properties: { companyId: { type: "string" }, person: PERSON_FELD, leadId: { type: "string" } } },
    schema: yup.object({ companyId: yup.string().trim().optional(), person: yup.string().trim().max(160).optional(), leadId: yup.string().trim().optional() }),
    run: async (args, c) => {
      try {
        const alle = await findeLeads(args, c.signal);
        if (!Array.isArray(alle)) return alle;
        if (alle.length > 1) {
          return {
            companyId: alle[0]!.lead.companyId,
            ...(alle[0]!.lead.companyName ? { firma: alle[0]!.lead.companyName } : {}),
            statusText: `${alle.length} Personen`,
            leads: alle.map((x) => ({ ...leadKurz(x.lead, x.strecke), strecke: x.strecke?.name ?? null, kontakte: x.aktivitaeten.length, ...(x.aktivitaeten[0] ? { letzterKontakt: verlaufKurz(x.aktivitaeten.reduce((a, b) => (b.zeitpunkt > a.zeitpunkt ? b : a))) } : {}) })),
            hinweis: "Jede Person hat ihren eigenen Stand und Verlauf. Den vollständigen Verlauf einer Person mit leadId oder person abrufen.",
          };
        }
        const r = alle[0]!;
        const wege = deps.leadWege ? await deps.leadWege.fuer([r.lead]) : null;
        return {
          ...leadKurz(r.lead, r.strecke),
          ...(wege ? { kontaktwege: wegeText(wege[r.lead.id]) } : {}),
          strecke: r.strecke?.name ?? null,
          pruefung: (r.lead.pruefung ?? []).map((p) => ({ kriterium: p.name ?? p.feld, status: p.status, ...(p.wert != null ? { wert: p.grenze ? `${p.grenze === "mindestens" ? "mindestens" : "höchstens"} ${p.wert}` : p.wert } : {}), ...(p.quelle ? { quelle: p.quelle } : {}), ...(p.quelleUrl ? { quelleUrl: p.quelleUrl } : {}), ...(p.geschaeftsjahr ? { geschaeftsjahr: p.geschaeftsjahr } : {}), geprueftAm: p.geprueftAm, ...(p.hinweis ? { hinweis: p.hinweis } : {}) })),
          verlauf: [...r.aktivitaeten].reverse().map(verlaufKurz),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `Lead ${String((r as { firma?: string }).firma ?? "")} · ${String((r as { statusText?: string }).statusText ?? "")}`),
  });

  const aufnehmen = defineTool({
    name: "strecke_lead_aufnehmen",
    summary: "Firmen oder einzelne Personen als Leads in eine Kontaktstrecke aufnehmen; erkennt Dubletten je Person und Kontaktsperren",
    category: "strecke",
    description:
      "Nimmt Leads in eine Strecke auf, im Chat oder als Schritt eines Workflows. Je Firma entweder ohne Person (die Prüfung wählt dann den Ansprechpartner) oder mit personen: Dann entsteht für jede Person ein eigener Lead mit eigenem Verlauf, eigener Aufgabe, Antwort und Wiedervorlage, und die Kriterien werden für genau diese Person geprüft. " +
      "status: 'pruefung' (Standard: die Kriterien werden erst geprüft), 'bereit' (qualifiziert, wartet auf die Tagesfreigabe) oder 'aktiv' (geht sofort in die Strecke). " +
      "Dieselbe Person derselben Firma wird nie doppelt aufgenommen; mehrfaches Aufrufen mit derselben Liste ist unschädlich. Liegt die Firma bei einem anderen Mitglied, bleibt sie dort. Gesperrte Firmen oder Personen werden nicht aufgenommen. " +
      "ergebnisse nennt je Person den Ausgang: aufgenommen, uebernommen (der wartende Lead der Firma ohne Ansprechpartner gilt jetzt dieser Person), schon_lead, bei_anderem_mitglied, gesperrt, ohne_person, fehler. companyId und personId immer aus einem Werkzeugergebnis verwenden, nie raten.",
    parameters: {
      type: "object",
      properties: {
        streckeId: { type: "string" },
        firmen: {
          type: "array",
          description: `Je Firma ein Eintrag; insgesamt höchstens ${LEADS_JE_AUFRUF} Leads je Aufruf`,
          items: {
            type: "object",
            properties: {
              companyId: { type: "string" },
              companyName: { type: "string" },
              personen: { type: "array", description: "Eine oder mehrere Personen dieser Firma, je Person ein eigener Lead. Leer = für diese Firma wird nichts aufgenommen", items: { type: "object", properties: { personId: { type: "string" }, personName: { type: "string" } }, required: ["personName"] } },
              personId: { type: "string", description: "Kurzform für genau eine Person" },
              personName: { type: "string", description: "Kurzform für genau eine Person" },
            },
            required: ["companyId"],
          },
        },
        status: { type: "string", enum: ["pruefung", "bereit", "aktiv"] },
      },
      required: ["streckeId", "firmen"],
    },
    schema: yup.object({
      streckeId: yup.string().trim().required(),
      firmen: yup
        .array()
        .of(
          yup.object({
            companyId: yup.string().trim().min(1).required(),
            companyName: yup.string().trim().max(240).nullable().optional(),
            personId: yup.string().trim().nullable().optional(),
            personName: yup.string().trim().max(160).nullable().optional(),
            personen: yup.array().of(personSchema).max(LEADS_JE_AUFRUF).nullable().optional(),
          }),
        )
        .min(1)
        .max(LEADS_JE_AUFRUF)
        .required(),
      status: yup.string().oneOf(["pruefung", "bereit", "aktiv"]).optional(),
    }),
    run: async (args, c) => {
      try {
        // Ein Eintrag je Lead. personen ausdruecklich leer heisst „niemand“, nicht „irgendwer“.
        const eintraege = args.firmen.flatMap((f): LeadEintrag[] => {
          const firma = { companyId: f.companyId, companyName: f.companyName || null };
          const einzeln = f.personId || f.personName ? [{ ...firma, personId: f.personId || null, personName: f.personName || null }] : [];
          if (!f.personen) return einzeln.length > 0 ? einzeln : [{ ...firma, personId: null, personName: null }];
          const mehrere = f.personen.map((p) => ({ ...firma, personId: p.personId || null, personName: p.personName || p.name || null, unklar: !(p.personId || p.personName || p.name) }));
          return einzeln.length + mehrere.length > 0 ? [...einzeln, ...mehrere] : [{ ...firma, personId: null, personName: null, unklar: true }];
        });
        if (eintraege.length > LEADS_JE_AUFRUF) return { error: `Höchstens ${LEADS_JE_AUFRUF} Leads je Aufruf; angegeben sind ${eintraege.length}. Bitte aufteilen.` };
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        const status = (args.status ?? "pruefung") as "pruefung" | "bereit" | "aktiv";
        const gueltig = eintraege.filter((e) => !e.unklar);
        const mitPerson = gueltig.some((e) => e.personId || e.personName);
        const firmen = new Set(gueltig.map((e) => e.companyId)).size;
        const nenne = (e: LeadEintrag): string => (e.personName || e.personId ? `${e.personName ?? e.personId} (${e.companyName ?? e.companyId})` : (e.companyName ?? e.companyId));
        if (gueltig.length > 0) {
          const wieViele = mitPerson ? `${gueltig.length} ${gueltig.length === 1 ? "Lead" : "Leads"} aus ${firmen} ${firmen === 1 ? "Firma" : "Firmen"}` : `${gueltig.length} ${gueltig.length === 1 ? "Firma" : "Firmen"}`;
          const v = await c.ui.confirmAction(
            {
              kind: "additive",
              prompt: `${wieViele} in die Strecke „${s.name}“ aufnehmen (${STATUS_TEXT[status]})?\n\n${gueltig.slice(0, 8).map(nenne).join(", ")}${gueltig.length > 8 ? " …" : ""}`,
              confirmValue: "ja",
              options: [{ value: "ja", label: "Aufnehmen" }, { value: "nein", label: "Verwerfen" }],
            },
            c.signal,
          );
          if (v !== "ja") return userDeclined("Leads aufnehmen");
        }
        const ergebnisse: LeadAusgang[] = [];
        let fehlerInFolge = 0;
        for (const e of eintraege) {
          // Nur ein Name (Register, Heute-Liste): den gespeicherten Kontakt dazu suchen, wenn er eindeutig ist.
          if (!e.unklar && !e.personId && e.personName && deps.leadWege) e.personId = await deps.leadWege.personId(e.companyId, e.personName);
          const wen: { companyId: string; firma?: string; person?: string; personId?: string } = { companyId: e.companyId, ...(e.companyName ? { firma: e.companyName } : {}), ...(e.personName ? { person: e.personName } : {}), ...(e.personId ? { personId: e.personId } : {}) };
          if (e.unklar) {
            ergebnisse.push({ ...wen, ausgang: "ohne_person", grund: "Keine Person angegeben; für diese Firma wurde nichts aufgenommen." });
            continue;
          }
          if (fehlerInFolge >= 3) {
            ergebnisse.push({ ...wen, ausgang: "fehler", grund: "Nicht versucht, weil die Aufnahme davor mehrfach gescheitert ist." });
            continue;
          }
          try {
            const r = await client.leadAnlegen({ streckeId: s.id, companyId: e.companyId, ...(e.companyName ? { companyName: e.companyName } : {}), ...(e.personId ? { personId: e.personId } : {}), ...(e.personName ? { personName: e.personName } : {}), status }, c.signal);
            fehlerInFolge = 0;
            if (!wen.firma && r.lead?.companyName) wen.firma = r.lead.companyName;
            const sperre = r.gesperrt[0];
            if (sperre) ergebnisse.push({ ...wen, ausgang: "gesperrt", sperre: sperre.art, ...(sperre.grund ? { grund: sperre.grund } : {}) });
            else if (r.lead && (r.neu || r.uebernommen)) ergebnisse.push({ ...wen, ausgang: r.neu ? "aufgenommen" : "uebernommen", leadId: r.lead.id });
            else if (r.lead) ergebnisse.push({ ...wen, ausgang: "schon_lead", leadId: r.lead.id, stand: STATUS_TEXT[r.lead.status], ...(r.lead.zustaendigName ? { liegtBei: r.lead.zustaendigName } : {}), ...(r.lead.streckeId !== s.id ? { grund: "Läuft schon in einer anderen Strecke." } : {}) });
            else if (r.vorhanden) ergebnisse.push({ ...wen, ausgang: "bei_anderem_mitglied", stand: STATUS_TEXT[r.vorhanden.status], liegtBei: r.vorhanden.zustaendigName ?? "anderem Mitglied" });
            else ergebnisse.push({ ...wen, ausgang: "fehler", grund: "Unerwartete Antwort; der Lead wurde nicht angelegt." });
          } catch (err) {
            if (c.signal.aborted) throw err;
            fehlerInFolge++;
            ergebnisse.push({ ...wen, ausgang: "fehler", grund: gatewayText(err) });
          }
        }
        const mit = (...a: LeadAusgang["ausgang"][]): LeadAusgang[] => ergebnisse.filter((x) => a.includes(x.ausgang));
        const gescheitert = mit("fehler");
        // Gar nichts gelungen: als Fehler melden, damit ein Workflow es wiederholt.
        if (gescheitert.length === ergebnisse.length) return { error: gescheitert[0]!.grund ?? "Die Aufnahme ist gescheitert.", ergebnisse };
        const ohneAusgang = (x: LeadAusgang): Omit<LeadAusgang, "ausgang"> => { const { ausgang: _, ...rest } = x; return rest; };
        return {
          strecke: s.name,
          aufgenommen: mit("aufgenommen").length,
          ...(mit("uebernommen").length ? { uebernommen: mit("uebernommen").length } : {}),
          ...(gescheitert.length ? { gescheitert: gescheitert.length } : {}),
          ergebnisse,
          neu: mit("aufgenommen").map(ohneAusgang),
          schonLead: mit("schon_lead", "bei_anderem_mitglied").map(ohneAusgang),
          gesperrt: mit("gesperrt").map(ohneAusgang),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "verworfen" : `${r.aufgenommen} aufgenommen, ${r.schonLead.length} schon Lead, ${r.gesperrt.length} gesperrt${r.gescheitert ? `, ${r.gescheitert} gescheitert` : ""}`),
  });

  const aendern = defineTool({
    name: "strecke_lead_aendern",
    summary: "Lead pausieren, stoppen, wieder aufnehmen, übergeben; Kontaktgrundlage oder Ansprechpartner festhalten",
    category: "strecke",
    description:
      "Ändert einen Lead: status ('aktiv' = (wieder) in die Strecke, 'pausiert' mit pausiertBis, 'gestoppt' mit stoppGrund, 'abgeschlossen', 'pruefliste', 'bereit', 'ausgeschieden'), zustaendig (Kennung eines Mitglieds), Ansprechpartner (personId, personName; der Lead gilt dann genau dieser Person) und kontaktgrundlage je Kanal " +
      "(einwilligung, bestandskunde, anfrage, mutmasslich, keine). Aus der Prüfliste zurück in die Strecke: status 'aktiv' (wenn der Nutzer das fehlende Kriterium selbst bestätigt hat) oder 'bereit'. Laufen bei der Firma mehrere Personen, leadId angeben; zustaendig gilt immer für alle Leads der Firma.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        leadId: { type: "string" },
        status: { type: "string", enum: [...LEAD_STATUS] },
        pausiertBis: { type: "string", description: "JJJJ-MM-TT" },
        stoppGrund: { type: "string" },
        zustaendig: { type: "string" },
        personId: { type: "string" },
        personName: { type: "string" },
        kontaktgrundlage: { type: "object", description: "{ mail: 'keine', telefon: 'mutmasslich' }" },
      },
    },
    schema: yup.object({
      companyId: yup.string().trim().optional(),
      leadId: yup.string().trim().optional(),
      status: yup.string().oneOf([...LEAD_STATUS]).optional(),
      pausiertBis: datum().optional(),
      stoppGrund: yup.string().trim().max(200).optional(),
      zustaendig: yup.string().trim().optional(),
      personId: yup.string().trim().optional(),
      personName: yup.string().trim().max(160).optional(),
      kontaktgrundlage: yup.object().default(undefined).optional(),
    }),
    run: async (args, c) => {
      try {
        const r = await findeLead(args, c.signal);
        if ("error" in r) return r;
        const was = [
          args.status ? `Stand: ${STATUS_TEXT[args.status as LeadStatus]}${args.pausiertBis ? ` bis ${args.pausiertBis}` : ""}` : "",
          args.stoppGrund ? `Grund: ${args.stoppGrund}` : "",
          args.zustaendig ? `übergeben an ${args.zustaendig} (gilt für alle Leads dieser Firma)` : "",
          args.personName ? `Ansprechpartner: ${args.personName}` : "",
          args.kontaktgrundlage ? `Kontaktgrundlage: ${Object.entries(args.kontaktgrundlage).map(([k, v]) => `${kanalName(k)} ${String(v)}`).join(", ")}` : "",
        ].filter(Boolean);
        if (was.length === 0) return { error: "Nichts zu ändern angegeben." };
        const v = await c.ui.confirmAction(
          { kind: "mutating", prompt: `Lead ${wer(r.lead)} ändern?\n\n${was.join("\n")}`, confirmValue: "ja", options: [{ value: "ja", label: "Ändern" }, { value: "nein", label: "Verwerfen" }] },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Lead ändern");
        const neu = await client.leadAendern(
          r.lead.id,
          {
            ...(args.status ? { status: args.status as LeadStatus } : {}),
            ...(args.pausiertBis ? { pausiertBis: args.pausiertBis } : {}),
            ...(args.stoppGrund ? { stoppGrund: args.stoppGrund } : {}),
            ...(args.zustaendig ? { zustaendig: args.zustaendig } : {}),
            ...(args.personId ? { personId: args.personId } : {}),
            ...(args.personName ? { personName: args.personName } : {}),
            ...(args.kontaktgrundlage ? { kontaktgrundlage: args.kontaktgrundlage as Record<string, "einwilligung" | "bestandskunde" | "anfrage" | "mutmasslich" | "keine"> } : {}),
          },
          c.signal,
        );
        return leadKurz(neu, r.strecke);
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : "userDeclined" in r ? "verworfen" : "Lead geändert"),
  });

  const faellig = defineTool({
    name: "strecke_faellig",
    summary: "Was in den Kontaktstrecken heute dran ist: je Lead der Schritt, und ob AVA vorbereiten muss oder der Mensch handeln",
    category: "strecke",
    description:
      "Listet, was heute fällig ist. zustand 'vorbereiten' = AVA muss den Schritt vorbereiten (Entwurf, Leitfaden, Brief); 'warten' = vorbereitet, der Mensch muss ausführen und bestätigen. Ohne Filter beides. Mit stufe nur ein Schritt (id der Stufe).",
    parameters: { type: "object", properties: { streckeId: { type: "string" }, stufe: { type: "string" }, zustand: { type: "string", enum: ["vorbereiten", "warten"] }, limit: { type: "integer" } } },
    schema: yup.object({ streckeId: yup.string().trim().optional(), stufe: yup.string().trim().optional(), zustand: yup.string().oneOf(["vorbereiten", "warten"]).optional(), limit: yup.number().integer().min(1).max(500).optional() }),
    run: async (args, c) => {
      try {
        const r = await client.faellig({ ...(args.streckeId ? { streckeId: args.streckeId } : {}), ...(args.stufe ? { stufe: args.stufe } : {}), ...(args.zustand ? { zustand: args.zustand as "vorbereiten" | "warten" } : {}), limit: args.limit ?? 100 }, c.signal);
        return {
          heute: r.heute,
          anzahl: r.items.length,
          items: r.items.map((f) => ({
            leadId: f.lead.id,
            companyId: f.lead.companyId,
            firma: f.lead.companyName,
            ...(f.lead.personName ? { person: f.lead.personName } : {}),
            ...(f.lead.personId ? { personId: f.lead.personId } : {}),
            stufe: f.stufe.id,
            schritt: f.stufe.name,
            kanal: f.stufe.kanal,
            zustand: f.zustand === "vorbereiten" ? "AVA bereitet vor" : "wartet auf dich",
            faelligAb: f.faelligAb,
          })),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.anzahl} fällig`),
  });

  const melden = defineTool({
    name: "strecke_schritt_melden",
    summary: "Festhalten, was mit einem Lead geschehen ist (gesendet, vernetzt, Antwort, Anruf-Ergebnis, Termin); schreibt die Strecke fort",
    category: "strecke",
    description:
      "Hält eine Aktivität zu einem Lead fest und schreibt die Strecke fort. So bestätigt der Nutzer Schritte, die er selbst ausgeführt hat, und so vermerkt AVA Vorbereitetes. " +
      "ereignis: entwurf (AVA hat vorbereitet), gesendet (Mail oder Nachricht ist raus), angefragt (Kontaktanfrage gesendet), angenommen (Anfrage angenommen), kommentar, antwort (mit klasse: interesse, einwand, spaeter, absage, widerspruch, abwesenheit, unklar), ruecklaeufer (unzustellbar), " +
      "freigegeben, uebergeben, zugestellt, fehler, ergebnis (Anruf, mit ergebnis: erreicht, nicht_erreicht, termin, spaeter, kein_interesse, widerspruch), termin, uebersprungen (Schritt auslassen, mit notiz als Grund), notiz. " +
      "Festgehalten wird immer bei einer Person: Laufen bei der Firma mehrere, person oder leadId angeben. " +
      "Wirkung: Interesse und Absage beenden die Strecke dieser Person auf allen Kanälen (andere Personen der Firma laufen weiter), Widerspruch setzt eine Kontaktsperre und hält alle Leads der Firma an, 'spaeter' pausiert bis wiedervorlage, Abwesenheit verschiebt, ein Termin schließt ab. " +
      "erfasstVon 'mitglied', wenn der Nutzer es selbst getan oder berichtet hat. Sagt der Nutzer „ist raus“, „hab ich geschickt“, „hat angenommen“, „nicht erreicht“, dann genau das festhalten und nicht nachfragen.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        person: PERSON_FELD,
        leadId: { type: "string" },
        kanal: { type: "string", description: "mail, linkedin, brief, telefon oder der Kanal der Stufe" },
        ereignis: { type: "string" },
        stufe: { type: "string", description: "id der Stufe, wenn es im Kanal mehrere gibt" },
        klasse: { type: "string", enum: [...ANTWORT_KLASSEN] },
        ergebnis: { type: "string", enum: [...ANRUF_ERGEBNISSE] },
        zeitpunkt: { type: "string", description: "ISO-8601; ohne = jetzt" },
        wiedervorlage: { type: "string", description: "JJJJ-MM-TT, bei 'spaeter' oder Abwesenheit" },
        notiz: { type: "string" },
        beleg: { type: "string", description: "Kennung des Belegs, damit nichts doppelt zählt" },
        link: { type: "string", description: "Adresse zum Schritt (Profil, Beitrag), wird am Eintrag gezeigt" },
        entwurf: { type: "string", description: "Bei ereignis 'entwurf': der vorbereitete Text zum Kopieren (Nachricht, Leitfaden)" },
        dokumentId: { type: "string", description: "Bei ereignis 'entwurf' für ein Dokument: Kennung aus dokument_erzeugen" },
        erfasstVon: { type: "string", enum: ["ava", "mitglied", "dienst"] },
      },
      required: ["kanal", "ereignis"],
    },
    schema: yup.object({
      companyId: yup.string().trim().optional(),
      person: yup.string().trim().max(160).optional(),
      leadId: yup.string().trim().optional(),
      kanal: kurzname().required(),
      ereignis: kurzname().required(),
      stufe: kurzname().optional(),
      klasse: yup.string().oneOf([...ANTWORT_KLASSEN]).optional(),
      ergebnis: yup.string().trim().max(60).optional(),
      zeitpunkt: yup.string().trim().optional(),
      wiedervorlage: datum().optional(),
      notiz: yup.string().trim().max(4000).optional(),
      beleg: yup.string().trim().max(300).optional(),
      link: yup.string().trim().max(600).matches(/^https?:\/\//, "Adresse mit http(s)").optional(),
      entwurf: yup.string().max(12_000).optional(),
      dokumentId: yup.string().trim().max(120).optional(),
      erfasstVon: yup.string().oneOf(["ava", "mitglied", "dienst"]).optional(),
    }),
    run: async (args, c) => {
      try {
        const r = await findeLead(args, c.signal);
        if ("error" in r) return r;
        let zeitpunkt: string | undefined;
        if (args.zeitpunkt) {
          const d = new Date(args.zeitpunkt);
          if (Number.isNaN(d.getTime())) return { error: "zeitpunkt ist kein gültiges Datum." };
          zeitpunkt = d.toISOString();
        }
        const was = `${kanalName(args.kanal)}: ${ereignisName(args.ereignis)}${args.klasse ? ` (${klasseName(args.klasse)})` : ""}${args.ergebnis ? ` (${args.ergebnis.replace(/_/g, " ")})` : ""}`;
        const v = await c.ui.confirmAction(
          { kind: "additive", prompt: `Festhalten für ${wer(r.lead)}?\n\n${was}${args.wiedervorlage ? `\nWiedervorlage: ${args.wiedervorlage}` : ""}${args.notiz ? `\n${args.notiz.slice(0, 300)}` : ""}`, confirmValue: "ja", options: [{ value: "ja", label: "Festhalten" }, { value: "nein", label: "Verwerfen" }] },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Schritt festhalten");
        const m = await client.melde(
          r.lead.id,
          {
            kanal: args.kanal,
            ereignis: args.ereignis,
            ...(args.stufe ? { stufe: args.stufe } : {}),
            ...(args.klasse ? { klasse: args.klasse as (typeof ANTWORT_KLASSEN)[number] } : {}),
            ...(args.ergebnis ? { ergebnis: args.ergebnis } : {}),
            ...(zeitpunkt ? { zeitpunkt } : {}),
            ...(args.wiedervorlage ? { wiedervorlage: args.wiedervorlage } : {}),
            ...(args.notiz ? { notiz: args.notiz } : {}),
            ...(args.beleg ? { beleg: args.beleg } : {}),
            ...(args.link || args.entwurf || args.dokumentId ? { daten: { ...(args.link ? { link: args.link } : {}), ...(args.entwurf ? { entwurf: args.entwurf } : {}), ...(args.dokumentId ? { dokumentId: args.dokumentId } : {}) } } : {}),
            erfasstVon: (args.erfasstVon ?? "ava") as "ava" | "mitglied" | "dienst",
          },
          c.signal,
        );
        if (m.fortschritt.gesperrt) deps.sperrenGeaendert?.();
        return {
          festgehalten: m.neu,
          ...(m.neu ? {} : { hinweis: "Dieser Beleg war schon festgehalten; nichts wurde doppelt gezählt." }),
          ...leadKurz(m.lead, r.strecke),
          ...(m.fortschritt.wirkung ? { wirkung: m.fortschritt.wirkung } : {}),
          ...(m.fortschritt.gesperrt ? { kontaktsperre: "gesetzt (Widerspruch): Für diese Firma und Person wird nichts mehr vorbereitet oder versendet." } : {}),
          ...(m.fortschritt.hinweis ? { hinweis: m.fortschritt.hinweis } : {}),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : "userDeclined" in r ? "verworfen" : "Schritt festgehalten"),
  });

  const tagesfreigabe = defineTool({
    name: "strecke_tagesfreigabe",
    summary: "Gibt qualifizierte Leads aus dem Vorrat in die Strecke, bis das Tagesziel für heute erreicht ist",
    category: "strecke",
    description: "Tagesfreigabe einer Strecke: qualifizierte Leads aus dem Vorrat (Stand „bereit“, höchste Bewertung zuerst) gehen in die Strecke, bis das Tagesziel für heute erreicht ist. An Tagen, die keine Arbeitstage der Strecke sind, passiert nichts. Mehrfaches Aufrufen am selben Tag gibt nicht mehr frei als das Tagesziel.",
    parameters: { type: "object", properties: { streckeId: { type: "string" } }, required: ["streckeId"] },
    schema: yup.object({ streckeId: yup.string().trim().required() }),
    run: async (args, c) => {
      try {
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        const v = await c.ui.confirmAction(
          { kind: "mutating", prompt: `Tagesfreigabe für „${s.name}“: bis zu ${s.tagesziel ?? "alle"} qualifizierte Leads gehen heute in die Strecke.`, confirmValue: "ja", options: [{ value: "ja", label: "Freigeben" }, { value: "nein", label: "Nicht jetzt" }] },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Tagesfreigabe");
        const r = await client.tagesfreigabe(s.id, c.signal);
        return { strecke: s.name, ...r, ...(r.arbeitstag ? {} : { hinweis: "Heute ist kein Arbeitstag dieser Strecke." }), ...(r.arbeitstag && r.tagesziel != null && r.heuteGesamt < r.tagesziel && r.vorrat === 0 ? { hinweis: `Der Vorrat ist leer: ${r.heuteGesamt} von ${r.tagesziel} für heute. Es fehlen geprüfte Leads.` } : {}) };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "nicht jetzt" : `${r.freigegeben} freigegeben, ${r.vorrat} im Vorrat`),
  });

  const GRUND_TEXT: Record<ZufuhrErgebnis["grund"], (r: ZufuhrErgebnis) => string | null> = {
    aufgenommen: () => null,
    vorrat_voll: (r) => `Der Vorrat reicht: ${r.vorrat} qualifizierte Leads warten (Ziel ${r.ziele.vorrat}). Es kommt nichts nach, bis er kleiner wird.`,
    genug_in_pruefung: (r) => `Es stehen schon ${r.inPruefung} Leads in Prüfung (Ziel ${r.ziele.inPruefung}).`,
    erschoepft: () => "Der Umkreis ist durchgesehen. Größeren Umkreis oder anderen Ort an der Strecke einstellen; sonst beginnt ein neuer Durchgang frühestens nach 30 Tagen.",
    nichts_gefunden: (r) => `Unter ${r.angesehen} angesehenen Firmen war keine passende. Der nächste Lauf sucht dahinter weiter.`,
  };

  const kandidaten = defineTool({
    name: "strecke_kandidaten",
    summary: "Nimmt neue Kandidaten aus der Zufuhr einer Strecke auf (Registerfirmen im Umkreis), vorgefiltert und ohne Dubletten",
    category: "strecke",
    description:
      "Sucht neue Kandidaten für eine Strecke, für die eine Zufuhr eingestellt ist (strecke_einrichten, zufuhr): Registerfirmen mit Sitz im Umkreis des Orts. Aufgenommen wird nur, was im Register aktiv ist, in der Organisation noch kein Lead ist, keine Kontaktsperre trägt und an keinem Pflichtkriterium scheitert, das sich schon aus den Stammdaten entscheiden lässt (z. B. Rechtsform). Die übrigen Kriterien prüft danach strecke_lead_pruefen. " +
      "Ohne limit wird nur aufgefüllt, solange der Vorrat nicht für etwa drei Arbeitstage reicht; mit limit werden so viele aufgenommen. vorschau=true nimmt nichts auf und zeigt nur, was aufgenommen würde. Die Suche merkt sich, wie weit sie gekommen ist; neuBeginnen=true sieht den Umkreis von vorn durch. Die Vorprüfung der Registerdaten zählt nicht als aktive Firma im Tarif.",
    parameters: {
      type: "object",
      properties: {
        streckeId: { type: "string" },
        limit: { type: "integer", description: "So viele aufnehmen (1 bis 200); ohne Angabe nach Bedarf" },
        vorschau: { type: "boolean", description: "true = nur zeigen" },
        neuBeginnen: { type: "boolean" },
      },
      required: ["streckeId"],
    },
    schema: yup.object({ streckeId: yup.string().trim().required(), limit: yup.number().integer().min(1).max(200).optional(), vorschau: yup.boolean().optional(), neuBeginnen: yup.boolean().optional() }),
    run: async (args, c) => {
      try {
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        // Kein Fehler: Die eigene Suche ist bewusst aus, ein noch laufender Ablauf soll nicht scheitern.
        if (!s.zufuhr) return { strecke: s.name, aufgenommen: 0, firmen: [], hinweis: `„${s.name}“ sucht nicht selbst nach neuen Kandidaten. Leads kommen über einen Workflow oder von Hand (strecke_lead_aufnehmen). Soll die Strecke selbst suchen, mit dem Nutzer Ort und Umkreis klären und über strecke_einrichten (zufuhr) setzen.` };
        if (!args.vorschau) {
          const v = await c.ui.confirmAction(
            {
              kind: "additive",
              prompt: `Neue Kandidaten für „${s.name}“ aufnehmen: Registerfirmen im Umkreis von ${s.zufuhr.radiusKm} km um ${s.zufuhr.near}${args.limit ? `, bis zu ${args.limit}` : ", so viele wie für den Vorrat nötig"}.`,
              confirmValue: "ja",
              options: [{ value: "ja", label: "Aufnehmen" }, { value: "nein", label: "Nicht jetzt" }],
            },
            c.signal,
          );
          if (v !== "ja") return userDeclined("Kandidaten aufnehmen");
        }
        const r = await client.zufuhr(s.id, { ...(args.limit ? { limit: args.limit } : {}), ...(args.vorschau ? { vorschau: true } : {}), ...(args.neuBeginnen ? { neuBeginnen: true } : {}) }, c.signal);
        const hinweis = r.aufgenommen.length > 0 ? (r.erschoepft ? "Damit ist der Umkreis durchgesehen." : null) : GRUND_TEXT[r.grund](r);
        return {
          strecke: s.name,
          ...(args.vorschau ? { vorschau: true } : {}),
          aufgenommen: r.aufgenommen.length,
          firmen: r.aufgenommen.slice(0, 25).map((k) => ({ companyId: k.companyId, name: k.name, ...(k.ort ? { ort: k.ort } : {}) })),
          angesehen: r.angesehen,
          ...(Object.keys(r.verworfen).length > 0 ? { aussortiert: r.verworfen } : {}),
          ...(r.nichtAktiv ? { imRegisterNichtAktiv: r.nichtAktiv } : {}),
          ...(r.schonLead ? { schonLead: r.schonLead } : {}),
          ...(r.gesperrt ? { gesperrt: r.gesperrt } : {}),
          inPruefung: r.inPruefung,
          vorrat: r.vorrat,
          ...(hinweis ? { hinweis } : {}),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "nicht jetzt" : `${r.aufgenommen} ${"vorschau" in r ? "würden aufgenommen" : "aufgenommen"}`),
  });

  const pruefen = defineTool({
    name: "kontakt_pruefen",
    summary: "Prüft vor einer Ansprache: Kontaktsperre? Ist die Firma schon Lead eines Mitglieds?",
    category: "strecke",
    description: "Prüft für Firma, Person oder Mail-Adresse, ob eine Kontaktsperre besteht (optional für einen Kanal) und ob die Firma in der Organisation schon Lead ist und bei wem. Vor jeder Ansprache außerhalb einer Strecke aufrufen.",
    parameters: { type: "object", properties: { companyId: { type: "string" }, personId: { type: "string" }, email: { type: "string" }, kanal: { type: "string" } } },
    schema: yup.object({ companyId: yup.string().trim().optional(), personId: yup.string().trim().optional(), email: yup.string().trim().optional(), kanal: kurzname().optional() }),
    run: async (args, c) => {
      if (!args.companyId && !args.personId && !args.email) return { error: "Firma, Person oder Adresse angeben." };
      try {
        const r = await client.pruefe({ ...(args.companyId ? { companyId: args.companyId } : {}), ...(args.personId ? { personId: args.personId } : {}), ...(args.email ? { email: args.email } : {}), ...(args.kanal ? { kanal: args.kanal } : {}) }, c.signal);
        return {
          gesperrt: r.gesperrt,
          sperren: r.sperren.map((s) => ({ sperrId: s.id, art: s.art, kanal: s.kanal ? kanalName(s.kanal) : "alle Kanäle", ...(s.bis ? { bis: s.bis } : {}), ...(s.grund ? { grund: s.grund } : {}) })),
          lead: r.lead ? { leadId: r.lead.id, stand: STATUS_TEXT[r.lead.status], liegtBei: r.lead.zustaendigName ?? null, ...(r.lead.stoppGrund ? { grund: r.lead.stoppGrund } : {}) } : null,
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : r.gesperrt ? "gesperrt" : r.lead ? "schon Lead" : "frei"),
  });

  const sperren = defineTool({
    name: "kontakt_sperren",
    summary: "Kontaktsperre setzen (Widerspruch, Absage, Pause bis Datum, ist Kunde); gilt für die ganze Organisation und alle Kanäle",
    category: "strecke",
    description:
      "Setzt eine Kontaktsperre für eine Firma, eine Person oder eine Mail-Adresse. art: widerspruch (will keine Werbung), absage, pause (mit bis), kunde (ist schon Kunde), manuell. Ohne kanal gilt sie für alle Kanäle und beendet laufende Strecken dieser Firma bzw. Person; mit kanal nur für diesen. " +
      "Gilt für die ganze Organisation. Von der Adresse wird nur eine Prüfsumme gespeichert, damit die Sperre auch nach dem Löschen der Person hält. Sagt der Nutzer, jemand wolle nicht mehr kontaktiert werden, sofort setzen.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" }, companyName: { type: "string" }, personId: { type: "string" }, personName: { type: "string" }, email: { type: "string" },
        art: { type: "string", enum: [...SPERR_ARTEN] }, kanal: { type: "string" }, bis: { type: "string", description: "JJJJ-MM-TT" }, grund: { type: "string" },
      },
      required: ["art"],
    },
    schema: yup.object({
      companyId: yup.string().trim().optional(), companyName: yup.string().trim().max(240).optional(), personId: yup.string().trim().optional(), personName: yup.string().trim().max(160).optional(),
      email: yup.string().trim().email().optional(), art: yup.string().oneOf([...SPERR_ARTEN]).required(), kanal: kurzname().optional(), bis: datum().optional(), grund: yup.string().trim().max(400).optional(),
    }),
    run: async (args, c) => {
      if (!args.companyId && !args.personId && !args.email) return { error: "Firma, Person oder Adresse angeben." };
      if (args.art === "pause" && !args.bis) return { error: "Eine Pause braucht ein Datum (bis)." };
      const wen = [args.companyName ?? args.companyId, args.personName ?? args.personId, args.email].filter(Boolean).join(", ");
      const v = await c.ui.confirmAction(
        { kind: "mutating", prompt: `Kontaktsperre setzen für ${wen}?\n\nArt: ${args.art}${args.kanal ? `, nur ${kanalName(args.kanal)}` : ", alle Kanäle"}${args.bis ? `, bis ${args.bis}` : ""}${args.grund ? `\nGrund: ${args.grund}` : ""}\n\nGilt für die ganze Organisation.`, confirmValue: "ja", options: [{ value: "ja", label: "Sperren" }, { value: "nein", label: "Verwerfen" }] },
        c.signal,
      );
      if (v !== "ja") return userDeclined("Kontaktsperre setzen");
      try {
        const s = await client.sperre({ ...(args.companyId ? { companyId: args.companyId } : {}), ...(args.companyName ? { companyName: args.companyName } : {}), ...(args.personId ? { personId: args.personId } : {}), ...(args.personName ? { personName: args.personName } : {}), ...(args.email ? { email: args.email } : {}), art: args.art as (typeof SPERR_ARTEN)[number], ...(args.kanal ? { kanal: args.kanal } : {}), ...(args.bis ? { bis: args.bis } : {}), ...(args.grund ? { grund: args.grund } : {}), quelle: "chat" }, c.signal);
        deps.sperrenGeaendert?.();
        return { gesperrt: true, sperrId: s.id, art: s.art, kanal: s.kanal ? kanalName(s.kanal) : "alle Kanäle", ...(s.bis ? { bis: s.bis } : {}) };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "verworfen" : "Kontaktsperre gesetzt"),
  });

  const sperrenListe = defineTool({
    name: "kontakt_sperren_liste",
    summary: "Kontaktsperren der Organisation anzeigen",
    category: "strecke",
    description: "Listet die geltenden Kontaktsperren der Organisation (Firma, Person oder Adresse, Art, Kanal, Frist, Grund), neueste zuerst.",
    parameters: { type: "object", properties: { limit: { type: "integer" } } },
    schema: yup.object({ limit: yup.number().integer().min(1).max(500).optional() }),
    run: async (args, c) => {
      try {
        const l = await client.sperren(args.limit ?? 100, c.signal);
        return { anzahl: l.length, sperren: l.map((s) => ({ sperrId: s.id, ...(s.companyName || s.companyId ? { firma: s.companyName ?? s.companyId } : {}), ...(s.personName || s.personId ? { person: s.personName ?? s.personId } : {}), ...(s.adresse ? { adresse: "gesperrt (nur als Prüfsumme gespeichert)" } : {}), art: s.art, kanal: s.kanal ? kanalName(s.kanal) : "alle Kanäle", ...(s.bis ? { bis: s.bis } : {}), ...(s.grund ? { grund: s.grund } : {}), seit: s.createdAt.slice(0, 10) })) };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.anzahl} Sperren`),
  });

  const sperreAufheben = defineTool({
    name: "kontakt_sperre_aufheben",
    summary: "Kontaktsperre aufheben (einen Widerspruch nur als Admin)",
    category: "strecke",
    description: "Hebt eine Kontaktsperre auf (sperrId aus kontakt_sperren_liste oder kontakt_pruefen). Einen Widerspruch kann nur ein Admin der Organisation aufheben, und nur, wenn die Person es ausdrücklich so will. Nie von selbst vorschlagen.",
    parameters: { type: "object", properties: { sperrId: { type: "string" } }, required: ["sperrId"] },
    schema: yup.object({ sperrId: yup.string().trim().required() }),
    run: async (args, c) => {
      const v = await c.ui.confirmAction(
        { kind: "destructive", prompt: "Kontaktsperre aufheben?\n\nDanach darf dieser Kontakt wieder angesprochen werden.", confirmValue: "ja", options: [{ value: "ja", label: "Aufheben" }, { value: "nein", label: "Abbrechen" }] },
        c.signal,
      );
      if (v !== "ja") return userDeclined("Kontaktsperre aufheben");
      try {
        await client.sperreAufheben(args.sperrId, c.signal);
        deps.sperrenGeaendert?.();
        return { aufgehoben: true };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "abgebrochen" : "Sperre aufgehoben"),
  });

  const kennzahlen = defineTool({
    name: "strecke_kennzahlen",
    summary: "Kennzahlen der Kontaktstrecken je Mitglied: Leads nach Stand, Aktivitäten je Kanal, Antworten nach Einordnung, Termine",
    category: "strecke",
    description: "Kennzahlen für einen Zeitraum (Standard: laufender Monat): je Mitglied eindeutige Leads nach Stand, Aktivitäten je Kanal (Entwürfe, gesendet, Briefe, Anrufe), Antworten nach Einordnung und Termine. Admins und Mitglieder mit Einsicht sehen alle Mitglieder, sonst nur die eigenen Zahlen.",
    parameters: { type: "object", properties: { von: { type: "string", description: "JJJJ-MM-TT" }, bis: { type: "string", description: "JJJJ-MM-TT" } } },
    schema: yup.object({ von: datum().optional(), bis: datum().optional() }),
    run: async (args, c) => {
      try {
        const k = await client.kennzahlen({ ...(args.von ? { von: args.von } : {}), ...(args.bis ? { bis: args.bis } : {}) }, c.signal);
        return {
          von: k.von,
          bis: k.bis,
          umfang: k.alle ? "alle Mitglieder" : "nur deine Zahlen",
          ...(k.vorpruefungen ? { vorpruefungenDiesenMonat: `${k.vorpruefungen.anzahl} von ${k.vorpruefungen.limit} (geprüfte Kandidaten; zählen nicht als aktive Firma)` } : {}),
          mitglieder: k.mitglieder.map((m) => ({
            name: m.name ?? m.actorId,
            leads: Object.fromEntries(Object.entries(m.leads).map(([s, n]) => [STATUS_TEXT[s as LeadStatus] ?? s, n])),
            aktivitaeten: Object.fromEntries(Object.entries(m.aktivitaeten).map(([key, n]) => { const [kanal, ereignis] = key.split("."); return [`${kanalName(kanal ?? "")}: ${ereignisName(ereignis ?? "")}`, n]; })),
            antworten: Object.fromEntries(Object.entries(m.antworten).map(([kl, n]) => [klasseName(kl), n])),
            termine: m.termine,
          })),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.mitglieder.length} Mitglied(er)`),
  });

  const einsicht = defineTool({
    name: "strecke_einsicht",
    summary: "Wer die Strecken aller Mitglieder einsehen darf (Controlling); als Admin vergeben oder entziehen",
    category: "strecke",
    description: "Zeigt, welche Mitglieder neben den Admins die Leads und Kennzahlen aller Mitglieder einsehen dürfen, und vergibt oder entzieht diese Einsicht (nur Admins; mitglied = Kennung des Mitglieds, einsicht = true/false). Einsicht heißt nur lesen.",
    parameters: { type: "object", properties: { mitglied: { type: "string" }, einsicht: { type: "boolean" } } },
    schema: yup.object({ mitglied: yup.string().trim().optional(), einsicht: yup.boolean().optional() }),
    run: async (args, c) => {
      try {
        if (args.mitglied && args.einsicht !== undefined) {
          const v = await c.ui.confirmAction(
            { kind: "mutating", prompt: args.einsicht ? `${args.mitglied} darf die Leads und Kennzahlen aller Mitglieder einsehen (nur lesen)?` : `Einsicht für ${args.mitglied} entziehen?`, confirmValue: "ja", options: [{ value: "ja", label: args.einsicht ? "Einsicht geben" : "Entziehen" }, { value: "nein", label: "Verwerfen" }] },
            c.signal,
          );
          if (v !== "ja") return userDeclined("Einsicht ändern");
          await client.setzeEinsicht(args.mitglied, args.einsicht, c.signal);
        }
        const r = await client.einsicht(c.signal);
        return { mitEinsicht: r.items.map((x) => x.name ?? x.actorId), duSelbst: r.ich, hinweis: "Admins der Organisation sehen immer alles." };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : "userDeclined" in r ? "verworfen" : `${r.mitEinsicht.length} mit Einsicht`),
  });

  /** Eine Voraussetzung fehlt: je nach Einstellung der Stufe auslassen, warten oder den Lead in die Pruefliste legen. */
  async function lasseAus(lead: KontaktLead, stufe: StreckenStufe, grund: string, signal: AbortSignal): Promise<{ weiter: boolean; ausgelassen?: boolean; wartet?: boolean; pruefliste?: boolean; grund: string; hinweis: string }> {
    const dann = ohneAngabe(stufe);
    if (dann === "warten") {
      await client.melde(lead.id, { kanal: stufe.kanal, ereignis: "wartet", stufe: stufe.id, notiz: grund }, signal);
      return { weiter: false, wartet: true, grund, hinweis: `„${stufe.name}“ wartet, bis die Angabe da ist. Ich sehe am nächsten Arbeitstag wieder nach; der Lead bleibt in der Strecke.` };
    }
    if (dann === "auslassen") {
      await client.melde(lead.id, { kanal: stufe.kanal, ereignis: "uebersprungen", stufe: stufe.id, notiz: grund }, signal);
      return { weiter: false, ausgelassen: true, grund, hinweis: `„${stufe.name}“ wurde ausgelassen; die folgenden Schritte laufen weiter.` };
    }
    await client.leadAendern(lead.id, { status: "pruefliste", stoppGrund: `${stufe.name}: ${grund}` }, signal);
    return { weiter: false, pruefliste: true, grund, hinweis: "Der Lead steht jetzt in der Prüfliste." };
  }

  /** Warum die Stufe bei diesem Lead gerade nicht vorzubereiten ist; null = sie ist dran. `genau` = der Lead ist ausdruecklich genannt, dann zaehlt auch eine zweite Nachschau am selben Tag. */
  function nichtDran(x: StreckenLeadMitVerlauf, stufeId: string, genau = false): string | null {
    const { lead, strecke } = x;
    if (!strecke) return "Die Firma ist in keiner Strecke.";
    if (!strecke.stufen.some((s) => s.id === stufeId)) return `Die Strecke „${strecke.name}“ hat keine Stufe „${stufeId}“.`;
    if (!strecke.aktiv) return "Die Strecke ist angehalten.";
    if (lead.status !== "aktiv") return `Der Lead ist nicht in der Strecke (${STATUS_TEXT[lead.status]}).`;
    const st = lead.stand?.[stufeId];
    if (st?.erledigtAm || st?.uebersprungenAm) return "Die Stufe ist schon erledigt.";
    if (st?.vorbereitetAm) return "Die Stufe ist schon vorbereitet und wartet auf den Menschen.";
    if (!st?.faelligAb || st.faelligAb > heuteBerlin()) return "Die Stufe ist noch nicht dran.";
    if (st.wartetSeit && st.geprueftAm === heuteBerlin() && !genau) return `Die Stufe wartet und wurde heute schon geprüft. ${st.grund ?? ""}`.trim();
    return null;
  }

  const stufeBeginnen = defineTool({
    name: "strecke_stufe_beginnen",
    summary: "Erster Schritt eines Ablaufs, der eine Stufe der Kontaktstrecke vorbereitet: prüft Stand, Kontaktsperre und Kontaktgrundlage",
    category: "strecke",
    description:
      "Für Abläufe, die eine Stufe einer Kontaktstrecke vorbereiten: prüft für die Firma, ob die Stufe jetzt dran und noch nicht vorbereitet ist (laufen mehrere Personen der Firma, ist je Aufruf eine an der Reihe), ob eine Kontaktsperre besteht und, wenn die Stufe es verlangt, ob eine Kontaktgrundlage für den Kanal dokumentiert ist. " +
      "Liefert `weiter` (true/false), den Lead, den Ansprechpartner, die Art des Entwurfs (`art` für ansprache_vorbereiten) und bei Briefen die Anschrift. Bei `weiter: false` nichts vorbereiten. Fehlt die Kontaktgrundlage, geschieht, was an der Stufe eingestellt ist: auslassen, warten oder der Lead kommt in die Prüfliste.",
    parameters: { type: "object", properties: { companyId: { type: "string" }, stufe: { type: "string", description: "id der Stufe" }, streckeId: { type: "string", description: "Nur Leads dieser Strecke" }, leadId: { type: "string", description: "Genau dieser Lead; ohne Angabe die nächste Person der Firma, bei der die Stufe dran ist" } }, required: ["companyId", "stufe"] },
    schema: yup.object({ companyId: yup.string().trim().required(), stufe: kurzname().required(), streckeId: yup.string().trim().optional(), leadId: yup.string().trim().optional() }),
    run: async (args, c) => {
      try {
        const r = await client.leadZuFirma(args.companyId, c.signal);
        const alle = leadsDerFirma(r).filter((x) => (!args.leadId || x.lead.id === args.leadId) && (!args.streckeId || x.lead.streckeId === args.streckeId));
        if (alle.length === 0) return { weiter: false, grund: !r.lead && r.vorhanden ? "Der Lead gehört einem anderen Mitglied." : "Die Firma ist in keiner Strecke." };
        const dran = alle.filter((x) => nichtDran(x, args.stufe, Boolean(args.leadId)) === null);
        const gewaehlt = reihum(`stufe:${args.stufe}`, dran);
        const stufe = gewaehlt?.strecke?.stufen.find((s) => s.id === args.stufe);
        if (!gewaehlt || !stufe) return { weiter: false, grund: nichtDran(alle[0]!, args.stufe) ?? "Die Stufe ist noch nicht dran." };
        const { lead, strecke, aktivitaeten } = gewaehlt;
        const sperre = await client.pruefe({ companyId: lead.companyId, ...(lead.personId ? { personId: lead.personId } : {}), kanal: stufe.kanal }, c.signal);
        if (sperre.gesperrt) return { weiter: false, gesperrt: true, grund: "Für diese Firma oder Person besteht eine Kontaktsperre." };
        if (stufe.grundlagePflicht) {
          const g = lead.kontaktgrundlage?.[stufe.kanal];
          if (!g || g === "keine") return lasseAus(lead, stufe, `Keine Kontaktgrundlage für ${kanalName(stufe.kanal)} dokumentiert.`, c.signal);
        }
        let anschrift: string[] | null = null;
        if (stufe.kanal === "brief" || (stufe.braucht ?? []).includes("anschrift")) {
          anschrift = await ladeAnschrift(lead, c.signal);
          if (!anschrift) return lasseAus(lead, stufe, "Keine vollständige Anschrift der Firma bekannt.", c.signal);
        }
        return {
          weiter: true,
          leadId: lead.id,
          companyId: lead.companyId,
          firma: lead.companyName ?? null,
          person: lead.personName ?? null,
          personId: lead.personId ?? null,
          strecke: strecke?.name ?? null,
          stufe: stufe.id,
          schritt: stufe.name,
          kanal: stufe.kanal,
          art: entwurfsart(stufe),
          ausfuehrung: stufe.ausfuehrung,
          ...(anschrift ? { anschrift } : {}),
          bisherigeKontakte: aktivitaeten.length,
        };
      } catch (err) {
        return { weiter: false, ...fehler(err) };
      }
    },
    preview: (r) => ((r as { weiter?: boolean }).weiter ? "Stufe ist dran" : `nicht dran: ${String((r as { grund?: string; error?: string }).grund ?? (r as { error?: string }).error ?? "")}`),
  });

  const stufeAuslassen = defineTool({
    name: "strecke_stufe_auslassen",
    summary: "Stufe einer Kontaktstrecke auslassen, weil etwas fehlt (z. B. keine Adresse, kein Profil)",
    category: "strecke",
    description: "Für Abläufe: lässt eine Stufe für einen Lead aus, weil eine Voraussetzung fehlt (z. B. keine nutzbare Mail-Adresse, kein LinkedIn-Profil). Was dann geschieht, ist an der Stufe eingestellt (ohneAngabe): auslassen und weiter, warten und am nächsten Arbeitstag wieder nachsehen, sonst kommt der Lead mit dem Grund in die Prüfliste. `grund` in einem Satz für den Nutzer.",
    parameters: { type: "object", properties: { companyId: { type: "string" }, leadId: { type: "string", description: "Der Lead aus strecke_stufe_beginnen" }, stufe: { type: "string" }, grund: { type: "string" } }, required: ["companyId", "stufe", "grund"] },
    schema: yup.object({ companyId: yup.string().trim().required(), leadId: yup.string().trim().optional(), stufe: kurzname().required(), grund: yup.string().trim().min(3).max(200).required() }),
    run: async (args, c) => {
      try {
        const alle = leadsDerFirma(await client.leadZuFirma(args.companyId, c.signal));
        // Aeltere Ablaeufe nennen den Lead nicht: gemeint ist der, dessen Stufe zuletzt begonnen wurde.
        const wann = (x: StreckenLeadMitVerlauf): number => zuletztDran.get(`stufe:${args.stufe}:${x.lead.id}`) ?? 0;
        const r = args.leadId ? alle.find((x) => x.lead.id === args.leadId) : [...alle].sort((x, y) => wann(y) - wann(x))[0];
        if (!r?.strecke) return { error: "Die Firma ist kein eigener Lead." };
        const stufe = r.strecke.stufen.find((s) => s.id === args.stufe);
        if (!stufe) return { error: `Die Strecke hat keine Stufe „${args.stufe}“.` };
        if (alle.length > 1 && !args.leadId && nichtDran(r, args.stufe) !== null) return { error: "Bei dieser Firma laufen mehrere Personen als eigene Leads. Mit leadId angeben, wer gemeint ist.", leads: alle.map(auswahl) };
        return await lasseAus(r.lead, stufe, args.grund, c.signal);
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : (r as { ausgelassen?: boolean }).ausgelassen ? "ausgelassen" : (r as { wartet?: boolean }).wartet ? "wartet auf eine Angabe" : "in der Prüfliste"),
  });

  /**
   * Postanschrift der Firma. Bei deutschen Firmen tragen die Stammdaten weder Strasse noch PLZ, sie
   * stehen nur im Registerblatt; andere Laender liefern sie mit den Stammdaten. Genommen wird die
   * erste vollstaendige Quelle, nie eine Mischung aus beiden. Null = keine Quelle ist vollstaendig.
   * Ein Fehler beim Abruf (Netz, Server) ist kein Befund und wird durchgereicht: Sonst liesse AVA
   * die Stufe fuer immer aus, obwohl es die Anschrift gibt.
   */
  async function firmenAnschrift(lead: KontaktLead, signal: AbortSignal): Promise<{ firma: string; strasse: string; plz: string; ort: string; land: string } | null> {
    const lies = async (pfad: string): Promise<Record<string, unknown> | null> => {
      try {
        return await deps.gateway.request<Record<string, unknown>>(pfad, { signal });
      } catch (err) {
        if (/^gateway 404\b/.test(err instanceof Error ? err.message : String(err))) return null;
        throw err;
      }
    };
    const s = (f: Record<string, unknown> | null, k: string): string => (typeof f?.[k] === "string" ? (f[k] as string).trim() : "");
    const pfad = `/v1/companies/${encodeURIComponent(lead.companyId)}`;
    const stamm = await lies(pfad);
    const land = s(stamm, "country") || landAusCompanyId(lead.companyId);
    const teile = (f: Record<string, unknown> | null) =>
      f && postanschrift({ street: s(f, "street"), houseNumber: s(f, "houseNumber"), zipCode: s(f, "zipCode"), city: s(f, "city") || s(f, "location") }, land as RegisterLand);
    const ausStamm = teile(stamm);
    const blatt = ausStamm ? null : await lies(`${pfad}/structured-content`);
    const adresse = ausStamm ?? teile(blatt);
    const firma = s(blatt, "name") || s(stamm, "name") || lead.companyName || "";
    return adresse && firma ? { firma, ...adresse, land } : null;
  }

  /** Anschrift fuer das Fensterfeld: Firma, ggf. Person, Strasse, PLZ Ort. Null, wenn etwas davon fehlt. */
  async function ladeAnschrift(lead: KontaktLead, signal: AbortSignal): Promise<string[] | null> {
    const a = await firmenAnschrift(lead, signal);
    return a && [a.firma, ...(lead.personName ? [lead.personName] : []), a.strasse, ...(a.land === "UK" ? [a.ort, a.plz] : [`${a.plz} ${a.ort}`])];
  }

  const ablaeufe = defineTool({
    name: "strecke_ablaeufe_anlegen",
    summary: "Legt zu einer Kontaktstrecke die Abläufe an, die jede Stufe von selbst vorbereiten (Entwurf, Nachricht, Brief, Leitfaden) und die Tagesfreigabe erledigen",
    category: "strecke",
    description:
      "Legt für jede Stufe einer Kontaktstrecke einen Ablauf an (oder bringt vorhandene auf den Stand der Strecke), der regelmäßig die fälligen Leads vorbereitet: Mail-Entwurf ins Postfach, LinkedIn-Text zum Kopieren, Brief als Dokument, Leitfaden für den Anruf. Dazu ein Ablauf für die Tagesfreigabe und einer für die Prüfung neuer Leads. " +
      "Die Abläufe versenden nichts: Sie bereiten vor und halten das fest; ausführen und bestätigen bleibt beim Menschen. Nach strecke_einrichten anbieten. takt = Abstand in Minuten (Standard 60, mindestens 15). Die Prüfung neuer Leads wartet darauf nicht: Solange takt höchstens 60 ist, geht sie weiter, sobald Daten da sind und am Registerportal Platz ist.",
    parameters: { type: "object", properties: { streckeId: { type: "string" }, takt: { type: "integer", description: "Minuten zwischen zwei Läufen, Standard 60" } }, required: ["streckeId"] },
    schema: yup.object({ streckeId: yup.string().trim().required(), takt: yup.number().integer().min(15).max(1440).optional() }),
    run: async (args, c) => {
      const dienst = deps.getWorkflows?.() ?? null;
      if (!dienst) return { error: "Abläufe stehen gerade nicht zur Verfügung." };
      try {
        const s = await client.strecke(args.streckeId, c.signal);
        if (!s) return { error: "Strecke nicht gefunden." };
        const plan = ablaeufeFuerStrecke(s, { takt: args.takt ?? 60, werkzeugDa: (n) => deps.werkzeugDa?.(n) ?? true });
        const anzuhalten = s.zufuhr ? [] : nachfuellAblaeufe(s.id);
        const v = await c.ui.confirmAction(
          {
            kind: "mutating",
            prompt:
              `Abläufe für „${s.name}“ anlegen?\n\n${plan.map((p) => `• ${p.def.name}`).join("\n")}\n\n` +
              `Sie laufen alle ${args.takt ?? 60} Minuten, solange AVA läuft, und bereiten vor, ohne jedes Mal zu fragen: Entwürfe ablegen, Texte und Dokumente erstellen, Schritte festhalten. Versendet wird dabei nichts.` +
              (anzuhalten.length > 0 ? `\n\nDie Strecke sucht nicht mehr selbst; angehalten wird: ${anzuhalten.map((w) => `„${w.name}“`).join(", ")}` : "") +
              (s.kriterien.length > 0 && (args.takt ?? 60) <= 60 ? `\n\nDie Prüfung neuer Leads läuft dazwischen weiter, sobald Daten da sind und am Registerportal Platz ist.` : "") +
              (plan.some((p) => p.hinweis) ? `\n\nHinweise:\n${plan.filter((p) => p.hinweis).map((p) => `• ${p.hinweis}`).join("\n")}` : ""),
            confirmValue: "ja",
            options: [{ value: "ja", label: "Anlegen" }, { value: "nein", label: "Verwerfen" }],
          },
          c.signal,
        );
        if (v !== "ja") return userDeclined("Abläufe anlegen");
        const angelegt: Array<{ ablauf: string; workflowId: string; hinweise?: string[] }> = [];
        const stufen = s.stufen.map((x) => ({ ...x }));
        for (const p of plan) {
          const alt = p.stufe ? stufen.find((x) => x.id === p.stufe)?.workflowId : dienst.list().find((w) => w.name === p.def.name)?.id;
          const vorhanden = alt && dienst.get(alt) ? alt : undefined;
          const r = dienst.save({ ...p.def, ...(vorhanden ? { id: vorhanden } : {}), enabled: true }, { createdBy: "agent" });
          angelegt.push({ ablauf: r.workflow.name, workflowId: r.workflow.id, ...(r.problems.length ? { hinweise: r.problems.map((x) => x.message).slice(0, 4) } : {}) });
          if (p.stufe) {
            const st = stufen.find((x) => x.id === p.stufe);
            if (st) st.workflowId = r.workflow.id;
          }
        }
        await client.speichere(s.id, { name: s.name, beschreibung: s.beschreibung ?? null, aktiv: s.aktiv, stufen, kriterien: s.kriterien, scoring: s.scoring ?? null, tagesziel: s.tagesziel ?? null, arbeitstage: s.arbeitstage, wirkungen: s.wirkungen ?? null, abwesenheitTage: s.abwesenheitTage ?? null }, c.signal);
        const angehalten = haltAn(anzuhalten);
        return { strecke: s.name, angelegt, ...(angehalten.length > 0 ? { angehalteneAblaeufe: angehalten } : {}), hinweis: "Die Abläufe laufen, solange AVA läuft. Was an einem Tag liegen bleibt, ist beim nächsten Lauf weiter fällig." };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : "userDeclined" in r ? "verworfen" : `${(r as { angelegt: unknown[] }).angelegt.length} Abläufe angelegt`),
  });

  /** Welche Rolle ein Dienst erfuellen muss, damit AVA eine Stufe dieses Kanals ausfuehren kann. */
  const VERSAND_ROLLE: Record<string, WerkzeugRollenArt> = { brief: "brief_versenden" };

  /** Anschrift in Feldern (fuer die Uebergabe an einen Dienst). */
  async function ladeAdressfelder(lead: KontaktLead, signal: AbortSignal): Promise<Record<string, string> | null> {
    const a = await firmenAnschrift(lead, signal);
    if (!a) return null;
    const { vorname, nachname } = namenTrennen(lead.personName);
    return { ...a, ...(vorname ? { vorname } : {}), ...(nachname ? { nachname } : {}) };
  }

  const freigeben = defineTool({
    name: "strecke_freigeben",
    summary: "Vorbereitete Fassung eines Schritts freigeben und über den verbundenen Dienst versenden (z. B. Brief); fragt vor jedem Versand einzeln",
    category: "strecke",
    description:
      "Für Schritte, die AVA nach Freigabe selbst ausführt (z. B. Brief über einen Briefdienst): nimmt die vorbereitete Fassung des Leads, übergibt sie an den verbundenen Dienst und hält Freigabe und Übergabe fest. " +
      "Manche Briefdienste (Versendio) nehmen kein PDF an, sondern verschicken einen dort angelegten Brief: Dann gilt die Kennung an der Stufe (dienstVorlageId, mit strecke_einrichten hinterlegen) oder einmalig vorlageId. " +
      "Vor dem Versand fragt der Dienst jedes Mal einzeln nach, mit Empfänger und Dokument; das lässt sich nicht dauerhaft erlauben. Derselbe Brief geht nie zweimal raus. " +
      "Vorher dem Nutzer die Fassung zeigen (strecke_lead nennt das Dokument); will er etwas ändern, erst mit dokument_erzeugen und `ersetzt` eine neue Fassung anlegen und mit strecke_schritt_melden (ereignis 'entwurf', dokumentId) festhalten. " +
      "Ist kein passender Dienst verbunden, sagt das Ergebnis, was fehlt.",
    parameters: {
      type: "object",
      properties: {
        companyId: { type: "string" },
        person: PERSON_FELD,
        leadId: { type: "string" },
        stufe: { type: "string", description: "id der Stufe; ohne Angabe die Stufe, deren Fassung wartet" },
        vorlageId: { type: "string", description: "Kennung des beim Dienst angelegten Briefs, nur für diesen Versand (sonst gilt dienstVorlageId der Stufe). Vom Nutzer, nie raten." },
        dienstWerkzeug: { type: "string", description: "Nur wenn mehrere verbundene Dienste in Frage kommen: der gewählte Name aus `kandidaten`" },
      },
    },
    schema: yup.object({ companyId: yup.string().trim().optional(), person: yup.string().trim().max(160).optional(), leadId: yup.string().trim().optional(), stufe: kurzname().optional(), vorlageId: yup.string().trim().max(120).optional(), dienstWerkzeug: yup.string().trim().max(80).optional() }),
    run: async (args, c) => {
      try {
        const r = await findeLead(args, c.signal);
        if ("error" in r) return r;
        const { lead, strecke } = r;
        if (!strecke) return { error: "Die Strecke dieses Leads gibt es nicht mehr." };
        if (lead.status !== "aktiv") return { error: `Der Lead ist nicht in der Strecke (${STATUS_TEXT[lead.status]}). Es wird nichts versendet.` };
        // Liegt der Brief schon beim Dienst, gibt es nichts vorzubereiten: Die Stufe muss nur dran sein.
        const offen = (s: StreckenStufe): boolean => {
          const st = lead.stand?.[s.id];
          if (!st || st.erledigtAm || st.uebersprungenAm) return false;
          return Boolean(st.vorbereitetAm) || (Boolean(s.dienstVorlageId ?? args.vorlageId) && Boolean(st.faelligAb) && st.faelligAb! <= heuteBerlin());
        };
        const stufe = args.stufe ? strecke.stufen.find((s) => s.id === args.stufe) : strecke.stufen.find((s) => s.ausfuehrung === "ava" && offen(s));
        if (!stufe) return { error: args.stufe ? `Die Strecke hat keine Stufe „${args.stufe}“.` : "Für diesen Lead wartet keine Fassung auf deine Freigabe." };
        if (stufe.ausfuehrung !== "ava") return { error: `„${stufe.name}“ führst du selbst aus. Halte es mit strecke_schritt_melden fest, sobald es erledigt ist.` };
        if (!offen(stufe)) return { error: `Für „${stufe.name}“ ist nichts vorbereitet oder der Schritt ist schon erledigt.` };
        const entwurf = r.aktivitaeten.find((a) => a.ereignis === "entwurf" && a.stufe === stufe.id);
        const dokumentId = typeof entwurf?.daten?.dokumentId === "string" ? entwurf.daten.dokumentId : null;
        const rollenArt = VERSAND_ROLLE[stufe.kanal];
        if (!rollenArt) return { error: `Für den Kanal ${kanalName(stufe.kanal)} gibt es keinen Dienst, über den AVA selbst ausführen kann. Führe den Schritt selbst aus und halte ihn fest.` };
        const alle = deps.werkzeuge?.() ?? [];
        const aufgeloest = rolleAufloesen("versand", allgemeineRolle(rollenArt), alle, args.dienstWerkzeug);
        if (!aufgeloest.tool) {
          if (aufgeloest.kandidaten.length > 1) return { error: "Mehrere verbundene Dienste können das. Frag den Nutzer, welcher es sein soll, und ruf mit `dienstWerkzeug` erneut auf.", kandidaten: aufgeloest.kandidaten };
          return { error: "Es ist kein Dienst verbunden, der das versenden kann, oder der Versand ist bei diesem Dienst noch nicht freigeschaltet. Verbinden unter Einstellungen → Verbindungen → Weitere Dienste. Bis dahin kann der Nutzer selbst versenden und es mit strecke_schritt_melden festhalten.", ...(dokumentId ? { dokumentId } : {}) };
        }
        const werkzeug = alle.find((x) => x.name === aufgeloest.tool);
        if (!werkzeug) return { error: "Der Dienst ist gerade nicht erreichbar." };
        // Was geht raus: das Dokument aus AVA oder ein Brief, der beim Dienst angelegt ist? Das entscheidet der Dienst.
        const ausDienst = feldFuer("briefvorlage", werkzeug) !== undefined && feldFuer("datei", werkzeug) === undefined;
        const vorlageId = args.vorlageId ?? stufe.dienstVorlageId ?? null;
        if (ausDienst && !vorlageId) {
          return {
            error:
              "Dieser Briefdienst nimmt kein Dokument aus AVA an, sondern verschickt einen Brief, der dort angelegt ist. Es fehlt dessen Kennung. " +
              "Frag den Nutzer danach und hinterlege sie an der Stufe (strecke_einrichten, dienstVorlageId); dann gilt sie für alle Leads. Es wurde nichts versendet.",
          };
        }
        const meta = !ausDienst && dokumentId ? new DokumentAblage().meta(dokumentId) : null;
        if (!ausDienst && !dokumentId) return { error: `Für „${stufe.name}“ gibt es noch kein fertiges Dokument. Erst mit dokument_erzeugen erstellen und mit strecke_schritt_melden (ereignis 'entwurf', dokumentId) festhalten.` };
        if (!ausDienst && !meta) return { error: "Das vorbereitete Dokument liegt nicht mehr in der Ablage. Bitte neu erzeugen." };
        // Fassung = was genau verschickt wird; Grundlage dafuer, dass derselbe Brief nie zweimal rausgeht.
        const fassung = meta ? meta.pruefsumme : `${stufe.id}:${vorlageId}`;
        const gegenstand = meta ? { dokumentId } : { vorlageId };
        const adresse = await ladeAdressfelder(lead, c.signal);
        if (!adresse) return { error: "Für die Firma ist keine vollständige Anschrift bekannt. Es wird nichts versendet." };
        const eigenschaften = Object.keys(((werkzeug.parameters ?? {}) as { properties?: Record<string, unknown> }).properties ?? {});
        const { args: abgebildet, offenePflichtfelder } = argumenteAbbilden(
          {
            ...(meta ? { "@datei": dokumentId } : { "@briefvorlage": vorlageId }),
            ...Object.fromEntries(Object.entries(adresse).map(([k, v]) => [`@${k}`, v])),
            // Eindeutig je Lead und Fassung: derselbe Brief geht nie zweimal raus.
            ...(eigenschaften.includes("vorgangsSchluessel") ? { vorgangsSchluessel: `${lead.id}:${fassung}` } : {}),
            ...(eigenschaften.includes("leadId") ? { leadId: lead.id } : {}),
            ...(eigenschaften.includes("companyId") ? { companyId: lead.companyId } : {}),
          },
          werkzeug,
        );
        if (offenePflichtfelder.length > 0) return { error: `Dem Dienst fehlen Angaben: ${offenePflichtfelder.join(", ")}. Es wurde nichts versendet.` };
        let ergebnis: Record<string, unknown>;
        try {
          ergebnis = (await werkzeug.run(werkzeug.parseArgs(abgebildet), c)) as Record<string, unknown>;
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err), versendet: false };
        }
        if (ergebnis?.userDeclined === true) return ergebnis;
        if (typeof ergebnis?.error === "string") return { error: ergebnis.error, versendet: false };
        const vorgang = (ergebnis?.vorgang ?? null) as { id?: string; zustand?: string; beleg?: string | null } | null;
        if (ergebnis?.gesendet !== true && ergebnis?.bereitsVorhanden !== true) return { error: "Der Dienst hat den Versand nicht bestätigt. Es wurde nichts festgehalten.", ergebnis };
        // Ein frueherer Versuch mit offenem oder gescheitertem Ausgang ist kein Versand.
        if (ergebnis.gesendet !== true && vorgang?.zustand !== "uebergeben" && vorgang?.zustand !== "bestaetigt") {
          return { error: `Zu dieser Fassung gibt es einen früheren Versuch, dessen Ausgang ${vorgang?.zustand === "fehler" ? "gescheitert" : "offen"} ist. Es wurde nichts versendet und nichts festgehalten. Erst mit strecke_vorgaenge klären, ob der Brief beim Dienst angekommen ist.`, versendet: false, ...(vorgang?.id ? { vorgangId: vorgang.id } : {}) };
        }
        const preisCent = (ergebnis?.ergebnis as { preisCent?: unknown } | null | undefined)?.preisCent;
        // Freigabe und Uebergabe festhalten; der Beleg macht das Festhalten wiederholbar, ohne doppelt zu zaehlen.
        await client.melde(lead.id, { kanal: stufe.kanal, ereignis: "freigegeben", stufe: stufe.id, beleg: fassung, erfasstVon: "mitglied", daten: { ...gegenstand } }, c.signal);
        const m = await client.melde(lead.id, { kanal: stufe.kanal, ereignis: "uebergeben", stufe: stufe.id, beleg: vorgang?.beleg ?? vorgang?.id ?? fassung, erfasstVon: "ava", daten: { ...gegenstand, ...(vorgang?.id ? { vorgang: vorgang.id } : {}) } }, c.signal);
        return {
          versendet: ergebnis.gesendet === true,
          ...(ergebnis.bereitsVorhanden === true ? { hinweis: "Diese Fassung war schon übergeben; sie wurde nicht noch einmal versendet." } : {}),
          ...(meta ? { dokument: meta.titel } : { verschickt: "der beim Dienst angelegte Brief", vorlageId }),
          ...(typeof preisCent === "number" ? { kosten: `${(preisCent / 100).toFixed(2).replace(".", ",")} €` } : {}),
          ...(vorgang?.beleg ? { vorgangskennung: vorgang.beleg } : {}),
          ...leadKurz(m.lead, strecke),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : (r as { userDeclined?: boolean }).userDeclined ? "nicht versendet" : (r as { versendet?: boolean }).versendet ? "versendet und festgehalten" : "war schon übergeben"),
  });

  const vorgaenge = defineTool({
    name: "strecke_vorgaenge",
    summary: "Versand-Vorgänge mit offenem Ausgang oder Fehler zeigen und klären",
    category: "strecke",
    description:
      "Zeigt Versand-Vorgänge, die einen Menschen brauchen: offen (der Dienst hat nicht geantwortet, es ist ungewiss, ob versendet wurde) oder gescheitert. Solange ein Vorgang offen ist, wird dieselbe Fassung nicht noch einmal versendet. " +
      "Klären: Der Nutzer sieht beim Dienst nach und sagt, ob es rausging (ausgang 'verschickt') oder nicht ('nicht_verschickt'; danach ist ein neuer Versuch möglich). Nie raten.",
    parameters: { type: "object", properties: { vorgangId: { type: "string" }, ausgang: { type: "string", enum: ["verschickt", "nicht_verschickt"] } } },
    schema: yup.object({ vorgangId: yup.string().trim().optional(), ausgang: yup.string().oneOf(["verschickt", "nicht_verschickt"]).optional() }),
    run: async (args, c) => {
      try {
        if (args.vorgangId && args.ausgang) {
          const v = await c.ui.confirmAction(
            { kind: "mutating", prompt: args.ausgang === "verschickt" ? "Vorgang als verschickt vermerken?\n\nDie Fassung gilt dann als übergeben und wird nicht erneut versendet." : "Vorgang als nicht verschickt vermerken?\n\nDanach kann dieselbe Fassung erneut versendet werden. Nur bestätigen, wenn beim Dienst sicher nichts angekommen ist.", confirmValue: "ja", options: [{ value: "ja", label: "Vermerken" }, { value: "nein", label: "Abbrechen" }] },
            c.signal,
          );
          if (v !== "ja") return userDeclined("Vorgang klären");
          await client.vorgangAendern(args.vorgangId, args.ausgang === "verschickt" ? { zustand: "bestaetigt" } : { zustand: "fehler", fehler: "nicht_gesendet: vom Nutzer geklärt" }, c.signal);
        }
        const r = await deps.gateway.request<{ items: Array<{ id: string; kanal: string; zustand: string; beleg: string | null; fehler: string | null; leadId: string | null; updatedAt: string }> }>("/v1/kontaktstrecke/vorgaenge", { signal: c.signal });
        return {
          anzahl: r.items.length,
          vorgaenge: r.items.map((x) => ({ vorgangId: x.id, kanal: kanalName(x.kanal), stand: x.zustand === "freigegeben" ? "offen: ungewiss, ob versendet" : `gescheitert${x.fehler ? `: ${x.fehler.replace(/^nicht_gesendet:\s*/, "")}` : ""}`, ...(x.zustand === "fehler" && (x.fehler ?? "").startsWith("nicht_gesendet:") ? { erneutMoeglich: true } : {}), ...(x.leadId ? { leadId: x.leadId } : {}), seit: x.updatedAt.slice(0, 16).replace("T", " ") })),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : "userDeclined" in r ? "abgebrochen" : `${(r as { anzahl: number }).anzahl} Vorgänge`),
  });

  /** Wann die vollstaendige Aufbereitung einer Firma zuletzt angestossen wurde (diese Sitzung). */
  const aufbereitungAb = new Map<string, number>();

  const leadPruefen = defineTool({
    name: "strecke_lead_pruefen",
    summary: "Lead gegen die Kriterien seiner Kontaktstrecke prüfen: je Kriterium erfüllt, nicht erfüllt oder unbekannt, mit Quelle; holt fehlende Daten von der günstigsten Quelle an",
    category: "strecke",
    description:
      "Prüft einen Lead gegen die Kriterien und die Bewertung seiner Strecke. Gilt der Lead einer bestimmten Person, werden die Kriterien nur für sie geprüft, nie für eine andere Person der Firma. Laufen mehrere Personen, nimmt companyId allein die nächste, die auf ihre Prüfung wartet. Ergebnis je Kriterium mit Wert und Quelle. Alles belegt: der Lead kommt in den Vorrat. Ein Pflichtkriterium verfehlt: er scheidet aus. Unbelegt, obwohl die Quelle vorliegt: Prüfliste. " +
      "Fehlt noch eine Datenquelle, wird die günstigste angestoßen (erst der Registerabruf, dann Gesellschafterliste und Abdruck, zuletzt die vollständige Aufbereitung für Abschluss und Kontaktdaten, die gegen das Kontingent zählt) und beim nächsten Aufruf weitergeprüft; das dauert Minuten bis Stunden. " +
      "Nie ein Kriterium als erfüllt annehmen, das hier als unbekannt steht. nurLesen=true prüft, ohne etwas abzurufen.",
    parameters: { type: "object", properties: { companyId: { type: "string" }, person: PERSON_FELD, leadId: { type: "string" }, nurLesen: { type: "boolean" } } },
    schema: yup.object({ companyId: yup.string().trim().optional(), person: yup.string().trim().max(160).optional(), leadId: yup.string().trim().optional(), nurLesen: yup.boolean().optional() }),
    run: async (args, c) => {
      try {
        const alle = await findeLeads(args, c.signal);
        if (!Array.isArray(alle)) return alle;
        const wartend = alle.filter((x) => x.lead.status === "pruefung").sort((x, y) => (x.lead.pruefStand?.zuletzt ?? "").localeCompare(y.lead.pruefStand?.zuletzt ?? ""));
        const r = alle.length === 1 ? alle[0]! : reihum("pruefen", wartend);
        if (!r) return { error: "Bei dieser Firma laufen mehrere Personen als eigene Leads, und keine wartet auf die Prüfung. Mit leadId oder person angeben, wer gemeint ist.", leads: alle.map(auswahl) };
        if (!args.nurLesen) {
          const v = await c.ui.confirmAction(
            { kind: "mutating", prompt: `${wer(r.lead)} gegen die Kriterien der Strecke prüfen?\n\nFehlende Daten rufe ich von der günstigsten Quelle ab; die Prüfung der Registerdaten zählt nicht als aktive Firma. Erfüllt die Firma alle Pflichtkriterien oder braucht ein Kriterium Abschluss oder Kontaktdaten, wird sie vollständig aufbereitet; das zählt gegen dein Kontingent.`, confirmValue: "ja", options: [{ value: "ja", label: "Prüfen" }, { value: "nein", label: "Verwerfen" }] },
            c.signal,
          );
          if (v !== "ja") return userDeclined("Lead prüfen");
        }
        const p = await client.pruefeLead(r.lead.id, !args.nurLesen, c.signal);
        let aufbereitung: string | null = null;
        // Wer alle Pflichtkriterien erfuellt, wird vollstaendig aufbereitet (Profil, Website, Kontakte),
        // auch wenn kein Kriterium diese Daten brauchte: Sonst fehlt der Ansprache die Grundlage.
        // Erst damit zaehlt die Firma als aktive Firma im Tarif.
        // Weitere Personen derselben Firma stossen sie nicht noch einmal an.
        const laeuftSchon = Date.now() - (aufbereitungAb.get(r.lead.companyId) ?? 0) < 60 * 60_000;
        const qualifiziertOhneBestand = p.urteil === "erfuellt" && p.imBestand === false && p.ruhend !== true && !laeuftSchon;
        if (p.urteil === "erfuellt" && p.ruhend === true) aufbereitung = "Die Firma ruht in deinem Bestand; aktiviere sie, damit sie vollständig aufbereitet wird.";
        if ((p.verlangt === "aufbereiten" || qualifiziertOhneBestand) && !args.nurLesen) {
          // Abschluss und Kontaktdaten entstehen nur bei der vollstaendigen Aufbereitung in der AVA des Nutzers.
          const imp = (deps.werkzeuge?.() ?? []).find((x) => x.name === "import_companies");
          if (!imp) aufbereitung = "Die vollständige Aufbereitung steht gerade nicht zur Verfügung.";
          else {
            try {
              const e = (await imp.run(imp.parseArgs({ companyIds: [r.lead.companyId], transactionName: `${qualifiziertOhneBestand ? "Leads" : "Prüfung"}: ${r.strecke?.name ?? "Kontaktstrecke"}` }), c)) as Record<string, unknown>;
              if (e?.userDeclined !== true && typeof e?.error !== "string") aufbereitungAb.set(r.lead.companyId, Date.now());
              aufbereitung = e?.userDeclined === true ? "Die Aufbereitung wurde abgelehnt." : typeof e?.error === "string" ? `Aufbereitung nicht gestartet: ${e.error}` : qualifiziertOhneBestand ? "Der Lead ist qualifiziert; die Firma wird jetzt vollständig aufbereitet (Profil, Website, Kontakte)." : "Die Firma wird vollständig aufbereitet; die Prüfung geht danach von selbst weiter.";
            } catch (err) {
              aufbereitung = `Aufbereitung nicht gestartet: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
        }
        const urteilText = { erfuellt: "Alle Pflichtkriterien sind belegt", ausgeschieden: "Scheidet aus", pruefliste: "Braucht deine Prüfung", offen: "Noch nicht entschieden" }[p.urteil];
        return {
          leadId: r.lead.id,
          ...(r.lead.personName ? { person: r.lead.personName } : {}),
          urteil: urteilText,
          begruendung: p.begruendung,
          ...(p.fehlt ? { fehlt: p.fehlt } : {}),
          ...(p.angestossen ? { abruf: p.angestossen === "register" ? "Registerabruf angestoßen" : "Gesellschafterliste und Abdruck angestoßen" } : {}),
          ...(aufbereitung ? { aufbereitung } : {}),
          ...(p.hinweis ? { hinweis: p.hinweis } : {}),
          ...(p.person ? { ansprechpartner: p.person.name } : {}),
          ...(p.score != null ? { bewertung: p.score, bewertungJeDimension: p.scoreDetails.map((d) => `${d.name} (${d.gewicht} %): ${d.wert == null ? "nicht bestimmbar" : Math.round(d.wert * 100) + " von 100"}`) } : {}),
          kriterien: (p.lead.pruefung ?? []).map((k) => ({ kriterium: k.name ?? k.feld, pflicht: k.muss, status: k.status === "erfuellt" ? "erfüllt" : k.status === "nicht_erfuellt" ? "nicht erfüllt" : "unbekannt", ...(k.wert != null ? { wert: k.wert } : {}), ...(k.quelle ? { quelle: k.quelle } : {}), ...(k.quelleUrl ? { quelleUrl: k.quelleUrl } : {}), ...(k.hinweis ? { hinweis: k.hinweis } : {}) })),
          stand: STATUS_TEXT[p.lead.status],
          ...(wartend.length > 1 ? { weitereInPruefung: wartend.filter((x) => x !== r).map((x) => ({ leadId: x.lead.id, person: x.lead.personName ?? "ohne Ansprechpartner" })) } : {}),
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${String(r.error)}` : "userDeclined" in r ? "verworfen" : String((r as { urteil?: string }).urteil ?? "geprüft")),
  });

  const felder = defineTool({
    name: "strecke_felder",
    summary: "Felder für Kriterien und Bewertung einer Kontaktstrecke, mit Datenquelle und möglichen Werten",
    category: "strecke",
    description:
      "Listet die Felder, über die Kriterien und Bewertungsformeln einer Strecke sprechen (z. B. Rechtsform, Alter der Firma, Rolle und Alter der Person, Beteiligung, Kennzahlen aus Abschlüssen, Prüfstand der Mail-Adresse), jeweils mit Datenquelle (Stufe 0 = ohne Abruf vorhanden … 4 = Kontaktdaten), dazu die erlaubten Vergleiche und Funktionen für Formeln. " +
      "Vor strecke_einrichten aufrufen, wenn Kriterien oder eine Bewertung gewünscht sind; nur Felder aus dieser Liste verwenden. Geprüft wird von der günstigsten Quelle zur teuersten und endet beim ersten verfehlten Pflichtkriterium.",
    parameters: { type: "object", properties: { bereich: { type: "string", enum: ["firma", "person", "finanzen", "kontakt"] } } },
    schema: yup.object({ bereich: yup.string().oneOf(["firma", "person", "finanzen", "kontakt"]).optional() }),
    run: async (args, c) => {
      try {
        const r = await deps.gateway.request<{ stufen: Array<{ stufe: number; name: string; beschreibung: string }>; felder: Array<{ id: string; name: string; typ: string; stufe: number; bereich: string; beschreibung: string; werte?: string[] }>; vergleiche: string[]; funktionen: string[] }>("/v1/kontaktstrecke/felder", { signal: c.signal });
        const liste = args.bereich ? r.felder.filter((f) => f.bereich === args.bereich) : r.felder;
        return {
          quellen: r.stufen.map((s) => `${s.stufe}: ${s.name} (${s.beschreibung})`),
          felder: liste.map((f) => ({ feld: f.id, name: f.name, art: f.typ === "zahl" ? "Zahl" : f.typ === "ja_nein" ? "ja/nein" : "Text", quelle: f.stufe, hinweis: f.beschreibung, ...(f.werte ? { werte: f.werte } : {}) })),
          vergleiche: r.vergleiche,
          formelFunktionen: r.funktionen,
          formelHinweis: "Eine Formel liefert einen Wert von 0 bis 1. Unbekannte Felder ergeben „unbekannt“; mit ?? einen Ersatzwert setzen, z. B. (finanzen.ergebnisPositivJahre ?? 0) / 3.",
        };
      } catch (err) {
        return fehler(err);
      }
    },
    preview: (r) => ("error" in r ? `Fehler: ${r.error}` : `${r.felder.length} Felder`),
  });

  return [strecken, erklaeren, einrichten, entfernen, ablaeufe, felder, leads, lead, aufnehmen, kandidaten, aendern, leadPruefen, faellig, melden, stufeBeginnen, stufeAuslassen, freigeben, vorgaenge, tagesfreigabe, pruefen, sperren, sperrenListe, sperreAufheben, kennzahlen, einsicht] as Tool[];
}

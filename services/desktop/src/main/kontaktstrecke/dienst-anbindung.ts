// Kontaktstrecke: Was ein verbundener Dienst ueber seinen Rueckkanal meldet (LinkedIn-Anfrage
// gesendet oder angenommen, Nachricht gesendet, Antwort), wird Aktivitaet am Lead. Gegenstueck zur
// Mail-Verfolgung (verfolgung-anbindung.ts), an keinen bestimmten Dienst gebunden: Es zaehlen die Art
// des Ereignisses und die LinkedIn-Adresse in der Nutzlast.
//
// Grundsatz wie dort: eindeutig einem eigenen Lead zuordnen oder gar nicht. Die Firma, die der Dienst
// nennt, geht vor der Firma, bei der das Profil im Bestand steht (PM-2027-0127). Passt nur der Name,
// wird der Fall zur Pruefung vorgelegt; was niemandem gehoert, meldet der Waechter wie gewohnt.

import { createHash } from "node:crypto";
import type { AktivitaetMeldung, AntwortKlasse, KontaktLead } from "../../shared/kontaktstrecke-types";
import { leadsDerFirma } from "../../shared/kontaktstrecke-ansicht";
import { eintragDerPerson, namensSchluessel } from "../../shared/kontaktstrecke-person";
import { ereignisKurz, ereignisText, typText, type Ereignis } from "../agent/tools/dienste";
import { antwortEinordnen, type AntwortEinordnung, type ModellAufruf } from "../mail-entwurf/verfolgung/einordnung";
import type { MeldeAntwort, StreckenClient } from "./client";
import { klasseName } from "./erklaeren";
import { istNichtGefunden, wer, type StreckenMeldung } from "./verfolgung-anbindung";

export type DienstArt = "angefragt" | "angenommen" | "gesendet" | "antwort";

/** Art eines Ereignisses aus seinem Typ („connection_request_accepted“, „Lead replied“); null = ohne Bedeutung fuer eine Strecke. */
export function dienstArt(typ: string | null | undefined): DienstArt | null {
  const t = (typ ?? "").toLowerCase().replace(/[^a-z]+/g, "_");
  if (/(^|_)(replied|reply|replies|responded|response_received|message_received|answered)(_|$)/.test(t)) return "antwort";
  if (/(connection|invitation|invite)/.test(t)) return /accept/.test(t) ? "angenommen" : /(^|_)sent(_|$)/.test(t) ? "angefragt" : null;
  if (/(message|inmail)/.test(t) && /(^|_)sent(_|$)/.test(t)) return "gesendet";
  return null;
}

const RECHTSFORM_WORTE = new Set(["gmbh", "mbh", "ag", "kg", "kgaa", "ohg", "gbr", "ug", "se", "ev", "eg", "ek", "co", "und", "and", "the", "der", "die", "das", "haftungsbeschraenkt", "ltd", "inc", "llc", "group", "gruppe", "holding", "deutschland", "germany"]);

function firmenWorte(name: string | null | undefined): string[] {
  return (name ?? "")
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !RECHTSFORM_WORTE.has(w));
}

/** Meinen zwei Schreibweisen dieselbe Firma? null = eine Angabe fehlt, also kein Widerspruch. */
export function gleicheFirma(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const x = firmenWorte(a);
  const y = firmenWorte(b);
  if (x.length === 0 || y.length === 0) return null;
  const [kurz, lang] = x.length <= y.length ? [x, y] : [y, x];
  // Das erste Wort traegt den Namen („Müller Maschinenbau“ und „Müller GmbH“); „Maschinenbau“ allein sagt nichts.
  return x[0] === y[0] || kurz.every((w) => lang.includes(w)) || x.join("") === y.join("");
}

/** So oft wird eine Antwort dem Modell vorgelegt (je Takt des Waechters einmal), bevor sie ohne Einordnung gemeldet wird. */
const MODELL_VERSUCHE = 3;

export interface DienstAnbindungDeps {
  client: StreckenClient;
  modell: ModellAufruf | null;
  melde: (m: StreckenMeldung) => void;
  /** Anzeigename des Dienstes. */
  dienstName: (slug: string) => string;
  log?: (zeile: string) => void;
}

/** Ein Ereignis von Hand einem Lead zuordnen oder neu auswerten (Werkzeug dienst_ereignis_zuordnen). */
export interface EreignisNachtrag {
  /** Welcher Lead ist gemeint? `leadId` = vom Nutzer genannt. null = keiner eindeutig. Aendert nichts. */
  finde(e: Ereignis, leadId?: string): Promise<KontaktLead | null>;
  /** Haelt das Ereignis an diesem Lead fest. `neu` = false, wenn es dort schon stand; null = nicht moeglich. `hinweis` = was es dazu zu sagen gibt. */
  halteFest(e: Ereignis, lead: KontaktLead): Promise<{ neu: boolean; lead: KontaktLead; klasse: string | null; hinweis: string | null } | null>;
}

/**
 * Baut den Empfaenger fuer den Waechter. true = erledigt: einem Lead zugeordnet und festgehalten oder
 * dem Nutzer zur Pruefung vorgelegt. Wirft, wenn das Gateway nicht erreichbar ist; das Ereignis
 * bleibt dann ungelesen und kommt erneut.
 */
export function dienstZuStrecke(deps: DienstAnbindungDeps): (e: Ereignis) => Promise<boolean> {
  return baue(deps).verarbeite;
}

/** Dieselbe Zuordnung auf Wunsch, auch fuer schon gelesene Ereignisse. Doppelt festgehalten wird nichts (gleicher Beleg). */
export function ereignisNachtrag(deps: DienstAnbindungDeps): EreignisNachtrag {
  return baue(deps).nachtrag;
}

interface Fund {
  lead: KontaktLead | null;
  firmenLeads: KontaktLead[];
  /** Leads, die dem Namen nach passen, aber nicht eindeutig sind. */
  fraglich: KontaktLead[];
}

function baue(deps: DienstAnbindungDeps): { verarbeite: (e: Ereignis) => Promise<boolean>; nachtrag: EreignisNachtrag } {
  const log = deps.log ?? (() => undefined);
  const ohneModell = new Map<string, number>();

  /** Alle eigenen Leads mit diesem Stand; null = zu viele, um „eindeutig“ sagen zu koennen. */
  async function eigeneLeads(status: KontaktLead["status"][]): Promise<KontaktLead[] | null> {
    const alle: KontaktLead[] = [];
    for (let seite = 0; seite < 10; seite++) {
      const r = await deps.client.leads({ status, limit: 500, offset: alle.length });
      alle.push(...r.items);
      if (r.items.length === 0 || alle.length >= r.gesamt) return alle;
    }
    return null;
  }

  async function findeLeads(e: Ereignis, person: string | undefined, firma: string | undefined): Promise<Fund> {
    const ziel = namensSchluessel(person ?? "");
    let fraglich: KontaktLead[] = [];
    /** Lead ueber alle eigenen: dieselbe Person (Kennung), sonst Name und Firma laut Dienst. `streng` = die Firma muss uebereinstimmen. */
    const suche = async (status: KontaktLead["status"][], streng: boolean): Promise<KontaktLead | null> => {
      const leads = await eigeneLeads(status);
      if (!leads) {
        log(`[strecke] Ereignis ${e.id} nicht zugeordnet: zu viele Leads für einen Abgleich nur über den Namen.`);
        return null;
      }
      const perId = e.personId ? leads.filter((l) => l.personId === e.personId) : [];
      // Ein einzelnes Wort („Müller“) reicht ueber alle Leads hinweg nicht.
      const gleich = ziel.includes(" ") ? leads.filter((l) => l.personName && namensSchluessel(l.personName) === ziel) : [];
      const sicher = gleich.filter((l) => gleicheFirma(l.companyName, firma) === true);
      const auswahl = sicher.length === 1 || perId.length === 0 && sicher.length > 0 ? sicher : perId.length > 0 ? perId : streng ? [] : gleich.filter((l) => gleicheFirma(l.companyName, firma) !== false);
      if (auswahl.length === 1) return auswahl[0]!;
      fraglich = [...new Set([...fraglich, ...perId, ...gleich])];
      if (gleich.length > 0) log(`[strecke] Ereignis ${e.id} passt zu ${gleich.length} Leads gleichen Namens, aber nicht eindeutig; nicht zugeordnet.`);
      return null;
    };
    // Erst laufende Leads; eine Antwort (womoeglich ein Widerspruch) und die Annahme einer Anfrage, die
    // noch offen war, zaehlen auch nach dem Ende.
    const ueberAlle = async (streng: boolean): Promise<KontaktLead | null> =>
      (await suche(["aktiv", "pausiert", "pruefliste", "bereit"], streng)) ?? (["antwort", "angenommen"].includes(dienstArt(e.typ) ?? "") ? await suche(["gestoppt", "abgeschlossen"], streng) : null);

    if (e.companyId) {
      let leads: KontaktLead[] = [];
      try {
        leads = leadsDerFirma(await deps.client.leadZuFirma(e.companyId)).map((x) => x.lead);
      } catch (err) {
        if (!istNichtGefunden(err)) throw err;
      }
      const lead = eintragDerPerson(leads, { personId: e.personId ?? null, name: person ?? null }, (l) => l);
      // Ein Lead ohne Ansprechpartner steht fuer die Firma.
      const hier = lead ?? (leads.length === 1 && !leads[0]!.personName ? leads[0]! : null);
      const widerspruch = hier ? gleicheFirma(hier.companyName, firma) === false : false;
      if (hier && !widerspruch) return { lead: hier, firmenLeads: leads, fraglich };
      // Das Profil steht im Bestand bei einer anderen Firma, als der Dienst nennt. Wer zu zweien
      // gehoert, kann der Lead der anderen sein; dann entscheiden Person oder Name samt Firma.
      const anderswo = await ueberAlle(true);
      if (anderswo) return { lead: anderswo, firmenLeads: [anderswo], fraglich };
      // Kein Lead bei der genannten Firma: Derselbe Mensch hier zaehlt (Dienste nennen Firmen oft anders
      // als das Register), ein Lead nur fuer die Firma dagegen nicht.
      // Steht die Firma des Ereignisses fest, ist ein Namensgleicher bei einer anderen kein Zweifelsfall.
      return { lead: lead ?? null, firmenLeads: widerspruch && !lead ? [] : leads, fraglich: fraglich.filter((l) => gleicheFirma(l.companyName, firma) !== false) };
    }
    if (!ziel.includes(" ")) return { lead: null, firmenLeads: [], fraglich };
    const lead = await ueberAlle(false);
    return { lead, firmenLeads: lead ? [lead] : [], fraglich };
  }

  const angaben = (e: Ereignis): { name?: string; firma?: string; linkedin?: string } => ereignisKurz(e) as { name?: string; firma?: string; linkedin?: string };

  async function verarbeite(e: Ereignis): Promise<boolean> {
    const art = dienstArt(e.typ);
    const k = angaben(e);
    if (!art || !k.linkedin) return false;
    const { lead, firmenLeads, fraglich } = await findeLeads(e, k.name, k.firma);
    if (!lead) log(`[strecke] Ereignis ${e.id} (${e.typ}) gehört zu keinem eigenen Lead${e.companyId ? `; das Profil ist bei ${e.companyId} hinterlegt` : ""}.`);
    if (!lead && (art !== "antwort" || firmenLeads.length === 0)) return legeVor(e, art, k, fraglich);
    const r = await schreibe(e, art, k, lead, firmenLeads);
    return r ? true : lead ? false : legeVor(e, art, k, fraglich);
  }

  /** Passt nur der Name, entscheidet der Nutzer. Je Person und Art einmal, nicht je Ereignis. */
  function legeVor(e: Ereignis, art: DienstArt, k: { name?: string; firma?: string; linkedin?: string }, fraglich: KontaktLead[]): boolean {
    const erster = fraglich[0];
    if (!erster) return false;
    const dienst = deps.dienstName(e.dienst);
    const wo = fraglich.slice(0, 3).map((l) => wer(l)).join("; ");
    deps.melde({
      companyId: erster.companyId, companyName: erster.companyName ?? erster.companyId,
      schluessel: `strecke:zuordnen:${createHash("sha256").update(`${e.dienst}|${k.linkedin!.toLowerCase()}|${art === "antwort" ? e.id : "stand"}`).digest("hex").slice(0, 32)}`,
      url: k.linkedin!, urlTitel: "Profil auf LinkedIn", dringend: art === "antwort",
      titel: `Rückmeldung ohne eindeutigen Lead: ${k.name ?? "unbekannte Person"}`,
      text: `${dienst} meldet „${typText(e.typ)}“ für ${k.name ?? "eine Person"}${k.firma ? ` (${k.firma})` : ""}. Dem Namen nach ${fraglich.length > 1 ? "passen mehrere Leads" : k.firma ? "passt dieser Lead, aber die Firma weicht ab" : "passt dieser Lead, aber eine Firma ist nicht genannt"}: ${wo}. Ich habe nichts eingetragen. Sag mir, zu welchem Lead es gehört, dann trage ich es nach.`,
    });
    return true;
  }

  async function schreibe(e: Ereignis, art: DienstArt, k: { name?: string; linkedin?: string }, lead: KontaktLead | null, firmenLeads: KontaktLead[], vonHand = false): Promise<{ r: MeldeAntwort; ein: AntwortEinordnung | null } | null> {
    if (!k.linkedin) return null;
    const zeitpunkt = ereignisZeit(e);
    const text = ereignisText(e);
    let ein: AntwortEinordnung | null = null;
    if (art === "antwort") {
      ein = text
        ? await antwortEinordnen({ kopf: nachrichtKopf(new Date(zeitpunkt)), text }, deps.modell, { bezug: new Date(zeitpunkt), log })
        : { klasse: "unklar", begruendung: `${deps.dienstName(e.dienst)} hat den Text der Antwort nicht mitgeschickt.`, quelle: "rueckfall" };
    }
    // Eine andere Person der Firma: Nur ein Widerspruch gilt fuer die ganze Firma.
    if (!lead && ein?.klasse !== "widerspruch") return null;
    if (ein?.modellFehlte && !vonHand) {
      // Erst noch einmal versuchen: Der Waechter laesst das Ereignis bei „nicht erreichbar“ ungelesen.
      const n = (ohneModell.get(e.id) ?? 0) + 1;
      if (n < MODELL_VERSUCHE) {
        ohneModell.set(e.id, n);
        throw new Error("KI-Modell nicht erreichbar, die Antwort ist noch nicht eingeordnet");
      }
    }
    ohneModell.delete(e.id);
    const ziel: KontaktLead = lead ?? { ...firmenLeads[0]!, personId: null, personName: k.name ?? null };

    const m: AktivitaetMeldung = {
      kanal: "linkedin", ereignis: art, zeitpunkt, erfasstVon: "dienst", beleg: belegVon(e, k.linkedin, art),
      ...(ein ? { klasse: ein.klasse, notiz: ein.begruendung, ...(ein.wiedervorlage ? { wiedervorlage: ein.wiedervorlage } : {}) } : {}),
      daten: { dienst: e.dienst, ereignisId: e.id, profilUrl: k.linkedin, ...(vonHand ? { vonHand: true } : {}) },
    };
    let r: MeldeAntwort;
    try {
      r = await deps.client.melde(ziel.id, m);
    } catch (err) {
      if (istNichtGefunden(err)) return null;
      throw err;
    }
    // Nicht neu: schon festgehalten (doppelt zugestellt, auf einem anderen Geraet verarbeitet) oder Sache des
    // zustaendigen Mitglieds, das dasselbe Ereignis selbst empfaengt (gemeinsames Konto beim Dienst). Das
    // entscheidet das Gateway; dann benachrichtigt auch nur dessen AVA (PM-2027-0129).
    if (r.neu && ein) benachrichtige(ein, ziel, r, text, k.linkedin, m.beleg!);
    else if (r.neu && r.fortschritt?.wirkung === "kanaele_angehalten") {
      deps.melde({
        companyId: ziel.companyId, companyName: ziel.companyName ?? ziel.companyId, schluessel: `strecke:${m.beleg!}`, url: k.linkedin, urlTitel: "Profil auf LinkedIn", dringend: false,
        titel: `Kontaktanfrage angenommen: ${wer(ziel)}`, text: `Die anderen Kanäle sind für diese Person angehalten. ${r.fortschritt.hinweis ?? ""}`.trim(),
      });
    }
    return { r, ein };
  }

  const nachtrag: EreignisNachtrag = {
    async finde(e, leadId) {
      const k = angaben(e);
      if (!dienstArt(e.typ) || !k.linkedin) return null;
      return leadId ? (await deps.client.lead(leadId)).lead : (await findeLeads(e, k.name, k.firma)).lead;
    },
    async halteFest(e, lead) {
      const art = dienstArt(e.typ);
      const r = art ? await schreibe(e, art, angaben(e), lead, [lead], true) : null;
      if (!r) return null;
      const hinweis = r.ein?.modellFehlte ? r.ein.begruendung : (r.r.fortschritt?.hinweis ?? null);
      return { neu: r.r.neu, lead: r.r.lead, klasse: r.ein?.klasse ?? null, hinweis };
    },
  };

  function benachrichtige(ein: AntwortEinordnung, lead: KontaktLead, r: MeldeAntwort, text: string | null, profil: string, beleg: string): void {
    const klasse: AntwortKlasse = ein.klasse;
    if (klasse === "abwesenheit") return;
    const zitat = text ? `„${text.length > 300 ? `${text.slice(0, 299)}…` : text}“ ` : "";
    const wo = text ? "" : " Die Antwort liegt auf LinkedIn.";
    const basis = { companyId: lead.companyId, companyName: lead.companyName ?? lead.companyId, schluessel: `strecke:${beleg}`, url: profil, urlTitel: "Profil auf LinkedIn" };
    const bis = r.lead.pausiertBis ? ` bis ${r.lead.pausiertBis}` : "";
    if (klasse === "interesse") deps.melde({ ...basis, dringend: true, titel: `Antwort mit Interesse: ${wer(lead)}`, text: `${zitat}Die Strecke ist für diesen Lead angehalten, damit nichts Weiteres rausgeht. Sag mir, wenn ich eine Antwort vorschlagen soll.` });
    else if (klasse === "widerspruch") deps.melde({ ...basis, dringend: false, titel: `Widerspruch: ${wer(lead)}`, text: `${zitat}Kontaktsperre gesetzt. Für diese Firma und Person wird nichts mehr vorbereitet oder versendet.` });
    else if (klasse === "spaeter") deps.melde({ ...basis, dringend: false, titel: `Später melden: ${wer(lead)}`, text: `${zitat}Der Lead ruht${bis} und kommt dann von selbst wieder.` });
    else if (klasse === "absage") deps.melde({ ...basis, dringend: false, titel: `Absage: ${wer(lead)}`, text: `${zitat}Die Strecke ist für diesen Lead beendet.` });
    else if (ein.modellFehlte) deps.melde({ ...basis, dringend: true, titel: `Neue Antwort: ${wer(lead)}`, text: `${zitat}Ich konnte sie nicht selbst einordnen, weil mein KI-Modell nicht geantwortet hat. Der Lead steht in deiner Prüfliste. Sag mir, wie es weitergeht, oder „Ordne die Antwort neu ein“.` });
    else deps.melde({ ...basis, dringend: true, titel: `Antwort braucht deine Einschätzung: ${wer(lead)}`, text: `${zitat}Einordnung: ${klasseName(klasse)}. Der Lead steht in deiner Prüfliste.${wo} ${ein.begruendung}`.trim() });
  }

  return { verarbeite, nachtrag };
}

/** Zeitpunkt laut Dienst, sofern plausibel; sonst der Empfang. */
function ereignisZeit(e: Ereignis): string {
  const n = (e.nutzlast && typeof e.nutzlast === "object" ? e.nutzlast : {}) as Record<string, unknown>;
  const empfangen = Date.parse(e.empfangenAt);
  const laut = typeof n.timestamp === "string" ? Date.parse(n.timestamp) : NaN;
  const jetzt = Number.isFinite(empfangen) ? empfangen : Date.now();
  return new Date(Number.isFinite(laut) && laut <= jetzt + 5 * 60_000 && laut > jetzt - 30 * 86_400_000 ? laut : jetzt).toISOString();
}

/** Stellt ein Dienst dasselbe Ereignis zweimal zu, hat es zwei Kennungen, aber denselben Zeitstempel. */
function belegVon(e: Ereignis, linkedin: string, art: DienstArt): string {
  const n = (e.nutzlast && typeof e.nutzlast === "object" ? e.nutzlast : {}) as Record<string, unknown>;
  const stempel = typeof n.timestamp === "string" || typeof n.timestamp === "number" ? `${linkedin.toLowerCase()}|${n.timestamp}` : e.id;
  return `dienst:${createHash("sha256").update(`${e.dienst}|${art}|${stempel}`).digest("hex").slice(0, 32)}`;
}

function nachrichtKopf(datum: Date): Parameters<typeof antwortEinordnen>[0]["kopf"] {
  return { messageId: null, bezuege: [], von: null, vonName: null, an: [], betreff: "", datum, inhaltsTyp: "text/plain", berichtsTyp: null, ref: null, wert: () => null };
}

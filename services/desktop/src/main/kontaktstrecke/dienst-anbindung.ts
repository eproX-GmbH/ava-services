// Kontaktstrecke: Was ein verbundener Dienst ueber seinen Rueckkanal meldet (LinkedIn-Anfrage
// gesendet oder angenommen, Nachricht gesendet, Antwort), wird Aktivitaet am Lead. Gegenstueck zur
// Mail-Verfolgung (verfolgung-anbindung.ts), an keinen bestimmten Dienst gebunden: Es zaehlen die Art
// des Ereignisses und die LinkedIn-Adresse in der Nutzlast.
//
// Grundsatz wie dort: eindeutig einem eigenen Lead zuordnen oder gar nicht. Was hier niemandem
// gehoert, meldet der Waechter als gewoehnliches Ereignis.

import { createHash } from "node:crypto";
import type { AktivitaetMeldung, AntwortKlasse, KontaktLead } from "../../shared/kontaktstrecke-types";
import { leadsDerFirma } from "../../shared/kontaktstrecke-ansicht";
import { eintragDerPerson, namensSchluessel } from "../../shared/kontaktstrecke-person";
import { ereignisKurz, ereignisText, type Ereignis } from "../agent/tools/dienste";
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

export interface DienstAnbindungDeps {
  client: StreckenClient;
  modell: ModellAufruf | null;
  melde: (m: StreckenMeldung) => void;
  /** Anzeigename des Dienstes. */
  dienstName: (slug: string) => string;
  log?: (zeile: string) => void;
}

/**
 * Baut den Empfaenger fuer den Waechter. true = einem Lead zugeordnet und festgehalten (der Nutzer
 * ist, wo noetig, schon benachrichtigt). Wirft, wenn das Gateway nicht erreichbar ist; das Ereignis
 * bleibt dann ungelesen und kommt erneut.
 */
export function dienstZuStrecke(deps: DienstAnbindungDeps): (e: Ereignis) => Promise<boolean> {
  const log = deps.log ?? (() => undefined);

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

  async function findeLeads(e: Ereignis, person: string | undefined, firma: string | undefined): Promise<{ lead: KontaktLead | null; firmenLeads: KontaktLead[] }> {
    const ziel = namensSchluessel(person ?? "");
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
      if (gleich.length > 0) log(`[strecke] Ereignis ${e.id} passt zu ${gleich.length} Leads gleichen Namens, aber nicht eindeutig; nicht zugeordnet.`);
      return null;
    };
    // Erst laufende Leads; eine Antwort (womoeglich ein Widerspruch) zaehlt auch nach dem Ende.
    const ueberAlle = async (streng: boolean): Promise<KontaktLead | null> =>
      (await suche(["aktiv", "pausiert", "pruefliste", "bereit"], streng)) ?? (dienstArt(e.typ) === "antwort" ? await suche(["gestoppt", "abgeschlossen"], streng) : null);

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
      if (hier) return { lead: hier, firmenLeads: leads };
      // Das Gateway nennt zu einem LinkedIn-Profil nur eine Firma. Wer zu zweien gehoert, kann der
      // Lead der anderen sein; dann entscheiden Person oder Name samt Firma (PM-2027-0126).
      const anderswo = await ueberAlle(true);
      return { lead: anderswo, firmenLeads: anderswo ? [anderswo] : leads };
    }
    if (!ziel.includes(" ")) return { lead: null, firmenLeads: [] };
    const lead = await ueberAlle(false);
    return { lead, firmenLeads: lead ? [lead] : [] };
  }

  return async (e) => {
    const art = dienstArt(e.typ);
    const k = ereignisKurz(e) as { name?: string; firma?: string; linkedin?: string };
    if (!art || !k.linkedin) return false;
    const { lead, firmenLeads } = await findeLeads(e, k.name, k.firma);
    if (!lead) log(`[strecke] Ereignis ${e.id} (${e.typ}) gehört zu keinem eigenen Lead${e.companyId ? `; das Profil ist bei ${e.companyId} hinterlegt` : ""}.`);
    if (!lead && (art !== "antwort" || firmenLeads.length === 0)) return false;

    const zeitpunkt = ereignisZeit(e);
    const text = ereignisText(e);
    let ein: AntwortEinordnung | null = null;
    if (art === "antwort") {
      ein = text
        ? await antwortEinordnen({ kopf: nachrichtKopf(new Date(zeitpunkt)), text }, deps.modell, { bezug: new Date(zeitpunkt), log })
        : { klasse: "unklar", begruendung: `${deps.dienstName(e.dienst)} hat den Text der Antwort nicht mitgeschickt.`, quelle: "rueckfall" };
    }
    // Eine andere Person der Firma: Nur ein Widerspruch gilt fuer die ganze Firma.
    if (!lead && ein?.klasse !== "widerspruch") return false;
    const ziel: KontaktLead = lead ?? { ...firmenLeads[0]!, personId: null, personName: k.name ?? null };

    const m: AktivitaetMeldung = {
      kanal: "linkedin", ereignis: art, zeitpunkt, erfasstVon: "dienst", beleg: belegVon(e, k.linkedin, art),
      ...(ein ? { klasse: ein.klasse, notiz: ein.begruendung, ...(ein.wiedervorlage ? { wiedervorlage: ein.wiedervorlage } : {}) } : {}),
      daten: { dienst: e.dienst, ereignisId: e.id, profilUrl: k.linkedin },
    };
    let r: MeldeAntwort;
    try {
      r = await deps.client.melde(ziel.id, m);
    } catch (err) {
      if (istNichtGefunden(err)) return false;
      throw err;
    }
    // Derselbe Beleg war schon festgehalten (doppelt zugestellt oder auf einem anderen Geraet verarbeitet).
    if (r.neu && ein) benachrichtige(ein, ziel, r, text, k.linkedin, m.beleg!);
    return true;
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
    else deps.melde({ ...basis, dringend: true, titel: `Antwort braucht deine Einschätzung: ${wer(lead)}`, text: `${zitat}Einordnung: ${klasseName(klasse)}. Der Lead steht in deiner Prüfliste.${wo} ${ein.begruendung}`.trim() });
  }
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

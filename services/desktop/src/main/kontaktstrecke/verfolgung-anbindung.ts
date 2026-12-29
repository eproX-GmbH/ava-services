// Kontaktstrecke KS4: Was die Mail-Verfolgung im Entwurfs-Postfach erkennt (gesendet,
// Antwort mit Einordnung, unzustellbar, LinkedIn-Benachrichtigung), wird hier zur
// Aktivitaet am Lead. Der Stand der Strecke schreibt sich im Gateway fort (Stopp bei
// Interesse, Sperre bei Widerspruch, Pause bei „spaeter“).
//
// Gemeldet wird dem Nutzer nur, was eine Handlung von ihm braucht oder was er wissen
// muss; „gesendet“ und „angenommen“ laufen still (docs/PLAN_KONTAKTSTRECKE.md KS9).

import type { VerfolgungEreignis } from "../../shared/mail-verfolgung";
import type { AktivitaetMeldung, KontaktLead } from "../../shared/kontaktstrecke-types";
import { leadsDerFirma } from "../../shared/kontaktstrecke-ansicht";
import { eintragDerPerson, eintragZurAdresse, namensSchluessel } from "../../shared/kontaktstrecke-person";
import type { MeldeAntwort, StreckenClient } from "./client";
import { klasseName } from "./erklaeren";

export { namensSchluessel };

export interface StreckenMeldung {
  dringend: boolean;
  titel: string;
  text: string;
  companyId: string;
  companyName: string;
  /** Eindeutig je Anlass, damit nichts doppelt gemeldet wird. */
  schluessel: string;
  url?: string;
  /** Beschriftung der Quelle hinter `url`. */
  urlTitel?: string;
}

export interface VerfolgungAnbindungDeps {
  client: StreckenClient;
  /** Rueckmeldung an die Adress-Muster (bestaetigt bzw. verwirft abgeleitete Adressen). */
  adressRueckmeldung?: (r: { email: string; ergebnis: "bounce" | "antwort"; hinweis?: string }) => Promise<void>;
  melde: (m: StreckenMeldung) => void;
  log?: (zeile: string) => void;
}

export function istNichtGefunden(err: unknown): boolean {
  return /gateway (403|404)/.test(err instanceof Error ? err.message : String(err));
}

export function wer(lead: KontaktLead): string {
  const firma = lead.companyName ?? lead.companyId;
  return lead.personName ? `${lead.personName}, ${firma}` : firma;
}

/** Baut den Empfaenger fuer `MailVerfolgung.onEreignis`. Wirft, wenn das Gateway nicht erreichbar ist (dann kommt das Ereignis erneut). */
export function verfolgungZuStrecke(deps: VerfolgungAnbindungDeps): (e: VerfolgungEreignis) => Promise<void> {
  const log = deps.log ?? (() => undefined);

  /** Haben mehrere Personen der Firma einen Lead, muss klar sein, wer gemeint ist; sonst entscheidet der Mensch. */
  function ausFirma(e: VerfolgungEreignis, leads: KontaktLead[]): KontaktLead | null {
    if (leads.length <= 1) return leads[0] ?? null;
    const lead = eintragDerPerson(leads, { personId: e.personId, name: e.person }, (l) => l) ?? (e.email ? eintragZurAdresse(leads, e.email, (l) => l) : null);
    if (lead) return lead;
    // Ein Widerspruch gilt fuer die ganze Firma: festhalten, auch ohne zu wissen, von wem er kam.
    if (e.art === "antwort" && e.klasse === "widerspruch") return { ...leads[0]!, personId: null, personName: null };
    log(`[strecke] ${e.art} zur Firma ${e.companyId} passt zu ${leads.length} Leads; nicht zugeordnet.`);
    if (e.art === "antwort" && e.klasse !== "abwesenheit") {
      const firma = leads[0]!.companyName ?? leads[0]!.companyId;
      deps.melde({
        companyId: leads[0]!.companyId, companyName: firma, schluessel: `strecke:zuordnung:${e.belegHash}`, dringend: true,
        titel: `Antwort zuordnen: ${firma}`,
        text: `Bei dieser Firma laufen mehrere Leads (${leads.map((l) => l.personName ?? "ohne Ansprechpartner").join(", ")}), und ich kann nicht sicher erkennen, von wem die Antwort ist${e.klasse ? ` (Einordnung: ${klasseName(e.klasse)})` : ""}. Festgehalten habe ich nichts. Sag mir, wer geantwortet hat.`,
      });
    }
    return null;
  }

  async function findeLead(e: VerfolgungEreignis): Promise<KontaktLead | null> {
    try {
      if (e.leadId) return (await deps.client.lead(e.leadId)).lead;
      if (e.companyId) return ausFirma(e, leadsDerFirma(await deps.client.leadZuFirma(e.companyId)).map((x) => x.lead));
    } catch (err) {
      if (istNichtGefunden(err)) return null;
      throw err;
    }
    // LinkedIn-Benachrichtigungen tragen nur den Namen: eindeutig einem eigenen, laufenden Lead zuordnen oder gar nicht.
    if ((e.art === "linkedin_angenommen" || e.art === "linkedin_kommentar") && e.person) {
      const ziel = namensSchluessel(e.person);
      if (!ziel) return null;
      const r = await deps.client.leads({ status: ["aktiv", "pausiert", "pruefliste", "bereit"], limit: 500 });
      const treffer = r.items.filter((l) => l.personName && namensSchluessel(l.personName) === ziel);
      if (treffer.length === 1) return treffer[0]!;
      if (treffer.length > 1) log(`[strecke] LinkedIn-Benachrichtigung zu „${e.person}“ passt zu ${treffer.length} Leads; nicht zugeordnet.`);
    }
    return null;
  }

  function meldung(e: VerfolgungEreignis): AktivitaetMeldung {
    const basis = { zeitpunkt: e.zeitpunkt, beleg: e.belegHash, erfasstVon: "dienst" as const, ...(e.stufe ? { stufe: e.stufe } : {}) };
    switch (e.art) {
      case "gesendet":
        return { ...basis, kanal: "mail", ereignis: "gesendet" };
      case "antwort":
        return { ...basis, kanal: "mail", ereignis: "antwort", klasse: e.klasse ?? "unklar", ...(e.wiedervorlage ? { wiedervorlage: e.wiedervorlage } : {}), ...(e.begruendung ? { notiz: e.begruendung } : {}) };
      case "ruecklaeufer":
        return { ...basis, kanal: "mail", ereignis: "ruecklaeufer", ...(e.grund ? { notiz: e.grund } : {}) };
      case "linkedin_angenommen":
        return { zeitpunkt: e.zeitpunkt, beleg: e.belegHash, erfasstVon: "dienst", kanal: "linkedin", ereignis: "angenommen", ...(e.profilUrl ? { daten: { profilUrl: e.profilUrl } } : {}) };
      case "linkedin_kommentar":
        return { zeitpunkt: e.zeitpunkt, beleg: e.belegHash, erfasstVon: "dienst", kanal: "linkedin", ereignis: "kommentar", ...(e.auszug ? { notiz: e.auszug } : {}), ...(e.beitragUrl ? { daten: { beitragUrl: e.beitragUrl } } : {}) };
    }
  }

  function benachrichtige(e: VerfolgungEreignis, lead: KontaktLead, r: MeldeAntwort): void {
    const basis = { companyId: lead.companyId, companyName: lead.companyName ?? lead.companyId, schluessel: `strecke:${e.art}:${e.belegHash}` };
    if (e.art === "antwort") {
      const klasse = e.klasse ?? "unklar";
      if (klasse === "abwesenheit") return;
      const grund = e.begruendung ? ` ${e.begruendung}` : "";
      if (klasse === "interesse") deps.melde({ ...basis, dringend: true, titel: `Antwort mit Interesse: ${wer(lead)}`, text: `Die Strecke ist für diesen Lead angehalten, damit nichts Weiteres rausgeht. Die Antwort liegt in deinem Postfach.${grund}` });
      else if (klasse === "widerspruch") deps.melde({ ...basis, dringend: false, titel: `Widerspruch: ${wer(lead)}`, text: `Kontaktsperre gesetzt. Für diese Firma und Person wird nichts mehr vorbereitet oder versendet.${grund}` });
      else if (klasse === "spaeter") deps.melde({ ...basis, dringend: false, titel: `Später melden: ${wer(lead)}`, text: `Der Lead ruht${r.lead.pausiertBis ? ` bis ${r.lead.pausiertBis}` : ""} und kommt dann von selbst wieder.${grund}` });
      else if (klasse === "absage") deps.melde({ ...basis, dringend: false, titel: `Absage: ${wer(lead)}`, text: `Die Strecke ist für diesen Lead beendet.${grund}` });
      else deps.melde({ ...basis, dringend: true, titel: `Antwort braucht deine Einschätzung: ${wer(lead)}`, text: `Einordnung: ${klasseName(klasse)}. Der Lead steht in deiner Prüfliste; die Antwort liegt in deinem Postfach.${grund}` });
      return;
    }
    if (e.art === "ruecklaeufer") {
      deps.melde({ ...basis, dringend: false, titel: `Unzustellbar: ${wer(lead)}`, text: `Die Mail kam nicht an${e.grund ? ` (${e.grund})` : ""}. Bitte die Adresse prüfen; die übrigen Schritte laufen weiter.` });
      return;
    }
    if (e.art === "linkedin_kommentar") {
      deps.melde({ ...basis, dringend: false, titel: `Kommentar auf LinkedIn: ${wer(lead)}`, text: `${e.auszug ? `„${e.auszug.slice(0, 200)}“ ` : ""}Sag mir, wenn ich einen Antwortvorschlag schreiben soll.`, ...(e.beitragUrl ? { url: e.beitragUrl } : {}) });
    }
  }

  return async (e) => {
    // Adress-Muster lernen unabhaengig davon, ob es einen Lead gibt. Eine Abwesenheitsnotiz bestaetigt nichts.
    if (e.email && deps.adressRueckmeldung) {
      if (e.art === "ruecklaeufer") await deps.adressRueckmeldung({ email: e.email, ergebnis: "bounce", ...(e.grund ? { hinweis: e.grund.slice(0, 120) } : {}) }).catch((err) => log(`[strecke] Adress-Rückmeldung gescheitert: ${err instanceof Error ? err.message : String(err)}`));
      if (e.art === "antwort" && e.klasse !== "abwesenheit") await deps.adressRueckmeldung({ email: e.email, ergebnis: "antwort" }).catch((err) => log(`[strecke] Adress-Rückmeldung gescheitert: ${err instanceof Error ? err.message : String(err)}`));
    }
    const lead = await findeLead(e);
    if (!lead) return;
    let r: MeldeAntwort;
    try {
      r = await deps.client.melde(lead.id, meldung(e));
    } catch (err) {
      // Fremder oder inzwischen entfernter Lead: nichts zu tun. Alles andere kommt erneut.
      if (istNichtGefunden(err)) return;
      throw err;
    }
    // Derselbe Beleg war schon festgehalten: nicht noch einmal melden.
    if (r.neu) benachrichtige(e, lead, r);
  };
}

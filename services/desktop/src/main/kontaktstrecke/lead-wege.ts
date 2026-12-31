// Kontaktstrecke: gespeicherte Kontaktwege zu Leads (PM-2026-0102). Dieselbe Zuordnung wie auf der
// Heute-Liste (heute/auswahl.ts, shared/personen-name.ts): „Maximilian Thilo Schröder“ aus dem
// Register findet den Kontakt „Maximilian Schröder“ derselben Firma; wer nur vielleicht gemeint ist,
// wird genannt, nie zugeordnet. Nur Gespeichertes, keine Recherche, keine Aenderung am Lead.

import type { KontakteFuerHeute } from "../heute/auswahl";
import { wegFuerVorgemerkt } from "../heute/auswahl";
import type { LeadKontaktwege } from "../../shared/kontaktstrecke-ansicht";
import type { KontaktLead } from "../../shared/kontaktstrecke-types";

export type KontakteQuelle = (companyId: string) => Promise<KontakteFuerHeute | "nicht_im_bestand" | null>;
export type LeadFuerWege = Pick<KontaktLead, "id" | "companyId" | "personId" | "personName">;

const GUELTIG_MS = 10 * 60_000;
const GLEICHZEITIG = 4;

export class LeadWege {
  private readonly gelesen = new Map<string, { am: number; k: Promise<KontakteFuerHeute | "nicht_im_bestand" | null> }>();
  constructor(private readonly quelle: KontakteQuelle, private readonly jetzt: () => number = Date.now) {}

  /** Die Kontakte dieser Firma haben sich geaendert: beim naechsten Mal neu lesen. */
  vergiss(companyId: string): void {
    this.gelesen.delete(companyId);
  }

  private async kontakte(companyId: string): Promise<KontakteFuerHeute | "nicht_im_bestand" | null> {
    const da = this.gelesen.get(companyId);
    if (da && this.jetzt() - da.am < GUELTIG_MS) return da.k;
    if (this.gelesen.size > 500) this.gelesen.clear();
    const k = this.quelle(companyId).catch(() => null);
    this.gelesen.set(companyId, { am: this.jetzt(), k });
    // Ein Fehlschlag gilt nicht zehn Minuten lang, „noch nicht recherchiert“ auch nicht.
    const r = await k;
    if (r === null || (r !== "nicht_im_bestand" && r.nochKeine)) this.gelesen.delete(companyId);
    return k;
  }

  async fuer(leads: LeadFuerWege[]): Promise<Record<string, LeadKontaktwege>> {
    const jeFirma = new Map<string, LeadFuerWege[]>();
    for (const l of leads) jeFirma.set(l.companyId, [...(jeFirma.get(l.companyId) ?? []), l]);
    const offen = [...jeFirma.entries()];
    const out: Record<string, LeadKontaktwege> = {};
    await Promise.all(
      Array.from({ length: GLEICHZEITIG }, async () => {
        for (let x = offen.shift(); x; x = offen.shift()) {
          const k = await this.kontakte(x[0]);
          for (const l of x[1]) out[l.id] = wegeZuLead(l, k);
        }
      }),
    );
    return out;
  }

  /** Kontakt-Id zu einem Namen, wenn die Zuordnung eindeutig ist; sonst null. */
  async personId(companyId: string, name: string): Promise<string | null> {
    return wegeZuLead({ id: "", companyId, personName: name }, await this.kontakte(companyId)).personId;
  }
}

export function wegeZuLead(l: LeadFuerWege, k: KontakteFuerHeute | "nicht_im_bestand" | null): LeadKontaktwege {
  const leer: LeadKontaktwege = { stand: "ok", personId: null, kontaktName: null, kanaele: [], firma: null, vielleicht: [] };
  if (!k) return { ...leer, stand: "nicht_abrufbar" };
  if (k === "nicht_im_bestand") return { ...leer, stand: "nicht_im_bestand" };
  if (k.nochKeine) return { ...leer, stand: "noch_keine" };
  const w = wegFuerVorgemerkt({ personId: l.personId ?? null, name: l.personName ?? null, rolle: null, kanaele: [] }, k);
  // Ohne genannte Person waehlt erst die Pruefung den Ansprechpartner: nur die Zentrale zeigen.
  if (!l.personId && !l.personName) return { ...leer, firma: w.firma, kanaele: w.firma.telefon ? [{ art: "zentrale", wert: w.firma.telefon }] : [] };
  const personId = w.person?.personId ?? null;
  const kontakt = personId ? k.personen.find((p) => p["personId"] === personId) : undefined;
  return { ...leer, personId: kontakt ? personId : null, kontaktName: typeof kontakt?.["name"] === "string" ? kontakt["name"] : null, kanaele: [w.kanal, ...w.weitereKanaele].filter((x) => x.wert), firma: w.firma, vielleicht: w.vielleicht };
}

/** Kontaktwege in Worten, fuer die Werkzeuge im Chat. */
export function wegeText(w: LeadKontaktwege | undefined): Record<string, unknown> | string {
  if (!w || w.stand === "nicht_abrufbar") return "gerade nicht abrufbar";
  if (w.stand === "nicht_im_bestand") return "unbekannt: Die Firma steht nicht in „Meine Firmen“.";
  if (w.stand === "noch_keine") return "noch keine: Die Firma steht in „Meine Firmen“, ihre Kontakte sind noch nicht recherchiert.";
  const wert = (art: string): string | null => w.kanaele.find((x) => x.art === art)?.wert ?? null;
  const mail = w.kanaele.find((x) => x.art === "mail");
  return {
    telefonPersoenlich: wert("durchwahl") ?? "unbekannt",
    telefonZentrale: w.firma?.telefon ?? "unbekannt",
    email: mail?.wert ? `${mail.wert} (${mail.pruefung ?? "bestätigt oder von der Website"})` : "unbekannt",
    linkedin: wert("linkedin") ?? "unbekannt",
    ...(w.firma?.anschrift ? { firmenanschrift: w.firma.anschrift } : {}),
    ...(w.kontaktName ? { ausKontakt: w.kontaktName } : {}),
    ...(w.personId ? { personId: w.personId } : {}),
    ...(w.vielleicht.length > 0 ? { vielleichtDieselbePerson: w.vielleicht } : {}),
  };
}

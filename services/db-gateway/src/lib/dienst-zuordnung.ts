// Rueckkanal: Wem gehoert ein Ereignis? (PM-2027-0127)
//
// Ein LinkedIn-Profil sagt sicher, WER gemeint ist, aber nicht, fuer WELCHE Firma: Wer bei zweien
// gefuehrt wird, kam bisher immer zu der zuletzt gesehenen, auch wenn der Dienst die andere nennt.
// Jetzt zaehlen der Reihe nach: der eigene Lead der genannten Firma, das Profil bei der genannten
// Firma, der einzige Lead bei einer Firma des Profils. Widerspricht alles der genannten Firma, steht
// nur die Person am Ereignis und keine Firma; die Strecke legt den Fall dann zur Pruefung vor.

import { kernWoerter, namensVerwandt } from "./firmen-zuordnung";
import { gleichePerson } from "./kontaktstrecke/lead-person";

export interface ProfilTreffer {
  personId: string;
  companyId: string;
  companyName?: string | null;
  isCurrent?: boolean | null;
}

export interface LeadTreffer {
  companyId: string;
  companyName?: string | null;
  personId?: string | null;
  personName?: string | null;
  status?: string | null;
}

export interface EreignisZuordnung {
  personId: string | null;
  companyId: string | null;
}

type Objekt = Record<string, unknown>;
const objekt = (v: unknown): Objekt | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Objekt) : null);

/** Name und Firma des Kontakts aus einer beliebigen Nutzlast (wie ereignisKurz im Desktop). */
export function kontaktAusNutzlast(n: unknown): { name: string | null; firma: string | null } {
  const o = objekt(n) ?? {};
  const huellen = [o, ...["metadata", "data", "payload"].map((k) => objekt(o[k])).filter((x): x is Objekt => x !== null)];
  const kontakt = huellen.flatMap((h) => ["leadData", "lead", "contact", "profile"].map((k) => objekt(h[k]))).filter((x): x is Objekt => x !== null);
  const feld = (orte: Objekt[], ...namen: string[]): string | null => {
    for (const ort of orte) for (const k of namen) {
      const v = ort[k];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 200);
    }
    return null;
  };
  // Ein „name“ ausserhalb des Kontakts kann auch der des Webhooks oder Ablaufs sein.
  const teile = [feld(kontakt, "firstName", "first_name"), feld(kontakt, "lastName", "last_name")].filter(Boolean).join(" ");
  return {
    name: feld(kontakt, "name", "fullName", "full_name") ?? (teile || null),
    firma: feld([...kontakt, ...huellen], "company", "companyName", "company_name"),
  };
}

/** 2 = gleich benannt, 1 = verwandt, 0 = eine andere Firma, null = eine Angabe fehlt. */
function firmenNaehe(firma: string | null, name: string | null | undefined): 0 | 1 | 2 | null {
  const a = kernWoerter(firma ?? "");
  const b = kernWoerter(name ?? "");
  if (a.length === 0 || b.length === 0) return null;
  if (a.join("") === b.join("")) return 2;
  return namensVerwandt(a, b) ? 1 : 0;
}

const BEENDET = new Set(["gestoppt", "abgeschlossen", "ausgeschieden"]);

/** Die eine Firma, auf die alle Eintraege zeigen; sonst null. */
function eineFirma<T extends { companyId: string }>(liste: T[]): T | null {
  return new Set(liste.map((x) => x.companyId)).size === 1 ? liste[0]! : null;
}

/** Die Firma mit der groessten Naehe, sofern eindeutig. */
function naechste<T extends { companyId: string; companyName?: string | null }>(liste: T[], firma: string): T | null {
  const mit = liste.map((x) => ({ x, n: firmenNaehe(firma, x.companyName) ?? 0 })).filter((y) => y.n > 0);
  const gleich = mit.filter((y) => y.n === 2);
  return eineFirma((gleich.length > 0 ? gleich : mit).map((y) => y.x));
}

export function ordneEreignisZu(a: { name: string | null; firma: string | null; profil: ProfilTreffer[]; leads: LeadTreffer[] }): EreignisZuordnung {
  const { profil, firma } = a;
  const personIds = [...new Set(profil.map((p) => p.personId))];
  const personAllein = personIds.length === 1 ? personIds[0]! : null;
  const bei = (companyId: string, lead?: LeadTreffer): EreignisZuordnung => ({
    companyId,
    personId: lead?.personId ?? profil.find((p) => p.companyId === companyId)?.personId ?? personAllein,
  });
  const gemeint = a.leads.filter((l) => personIds.some((id) => id === l.personId) || (a.name !== null && gleichePerson({ personName: a.name }, { personName: l.personName })));
  // Erst laufende Leads; beendete zaehlen nur, wenn es keine laufenden gibt.
  const laufend = gemeint.filter((l) => !BEENDET.has(l.status ?? ""));
  const leads = laufend.length > 0 ? laufend : gemeint;
  const firmenDesProfils = new Set(profil.map((p) => p.companyId));

  if (firma) {
    const lead = naechste(leads, firma);
    if (lead) return bei(lead.companyId, lead);
    const p = naechste(profil, firma);
    if (p) return bei(p.companyId);
  }
  // Dieselbe Person laut Profil und ein Lead von ihr bei einer ihrer Firmen: LinkedIn nennt Firmen oft anders als das Register.
  const amProfil = eineFirma(leads.filter((l) => firmenDesProfils.has(l.companyId)));
  if (amProfil) return bei(amProfil.companyId, amProfil);
  // Ohne Firmenangabe (oder ohne bekannte Firmennamen) zaehlt das Profil, wenn es auf eine Firma zeigt.
  const offen = firma ? profil.filter((p) => firmenNaehe(firma, p.companyName) === null) : profil;
  const einzig = offen.length === profil.length ? (eineFirma(offen) ?? eineFirma(offen.filter((p) => p.isCurrent === true))) : null;
  return einzig ? bei(einzig.companyId) : { personId: personAllein, companyId: null };
}

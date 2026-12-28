// Kontaktstrecke: wer ist gemeint? Ein Lead gehoert entweder zu einer Firma (Ansprechpartner
// waehlt die Pruefung) oder zu genau einer Person dieser Firma. Hier steht an einer Stelle, wann
// zwei Angaben dieselbe Person meinen und wie der Dubletten-Schluessel eines Leads aussieht.

import { gleicherName, nameGefaltet } from "../personen-regel";

export interface PersonAngabe {
  personId?: string | null;
  personName?: string | null;
}

const text = (v: string | null | undefined): string => (v ?? "").trim();

export function hatPerson(p: PersonAngabe): boolean {
  return text(p.personId) !== "" || text(p.personName) !== "";
}

/** Dubletten-Schluessel innerhalb einer Firma; leer = Firmen-Lead ohne genannte Person. */
export function personSchluesselFuer(p: PersonAngabe): string {
  const id = text(p.personId);
  if (id) return `p:${id}`;
  const name = text(p.personName);
  return name ? `n:${nameGefaltet(name) || name.toLowerCase()}` : "";
}

/**
 * Dieselbe Person innerhalb EINER Firma? Gleiche Kennung oder gleicher Name. Verschiedene
 * Kennungen mit gleichem Namen gelten als dieselbe Person: Register und Kontaktdaten vergeben je
 * eigene Kennungen, und zweimal anzuschreiben waere der schlimmere Fehler.
 */
export function gleichePerson(a: PersonAngabe, b: PersonAngabe): boolean {
  const ia = text(a.personId);
  const ib = text(b.personId);
  if (ia && ia === ib) return true;
  return gleicherName(a.personName, b.personName);
}

/**
 * Die genannte Person in einer Liste: erst die Kennung, dann der genau gleiche Name, dann ein
 * passender Name, wenn er eindeutig ist. Findet sich niemand, bleibt es dabei (nie jemand anderes).
 */
export function findePerson<T extends { personId?: string | null; name: string }>(liste: T[], p: PersonAngabe): T | undefined {
  const id = text(p.personId);
  const perId = id ? liste.find((x) => x.personId === id) : undefined;
  if (perId) return perId;
  const name = text(p.personName);
  if (!name) return undefined;
  const form = nameGefaltet(name);
  const genau = form ? liste.find((x) => nameGefaltet(x.name) === form) : undefined;
  if (genau) return genau;
  const passend = liste.filter((x) => gleicherName(x.name, name));
  return passend.length === 1 ? passend[0] : undefined;
}

// Kontaktstrecke: den richtigen Lead finden, wenn mehrere Personen einer Firma je einen eigenen
// haben. Gilt fuer Hauptprozess und Oberflaeche; ohne Abhaengigkeit zu einem von beiden.
//
// Grundsatz: eindeutig oder gar nicht. Einen Schritt oder eine Antwort bei der falschen Person
// festzuhalten waere schlimmer als nachzufragen.

import type { KontaktLead } from "./kontaktstrecke-types";

/** Namen vergleichbar machen: „Dr. Mustermann, Max“ und „Max Mustermann“ ergeben dasselbe. */
export function namensSchluessel(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/\b(dr|prof|dipl|ing|mba|msc|bsc|ll\.?m|med|h\.?c|rer|nat|pol|jur)\b\.?/g, " ")
    .replace(/[^a-z\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((t) => t.length > 1)
    .sort()
    .join(" ");
}

type MitPerson = Pick<KontaktLead, "personId" | "personName">;

const teile = (name: string | null | undefined): string[] => namensSchluessel(name ?? "").split(" ").filter(Boolean);
const enthaelt = (gross: string[], klein: string[]): boolean => klein.every((t) => gross.includes(t));

/**
 * Der Eintrag dieser Person: erst die Kennung, dann der gleiche Name, dann ein Name, der den
 * anderen ganz enthaelt (Rufname, nur der Nachname). Passen mehrere, kommt null zurueck.
 */
export function eintragDerPerson<T>(liste: T[], person: { personId?: string | null; name?: string | null }, von: (x: T) => MitPerson): T | null {
  if (person.personId) {
    const perId = liste.filter((x) => von(x).personId === person.personId);
    if (perId.length === 1) return perId[0]!;
  }
  // „Frau Berg“ meint Berg.
  const ziel = teile((person.name ?? "").trim().replace(/^(herrn?|frau)\s+/i, ""));
  if (ziel.length === 0) return null;
  const gleich = liste.filter((x) => teile(von(x).personName).join(" ") === ziel.join(" "));
  if (gleich.length === 1) return gleich[0]!;
  if (gleich.length > 1) return null;
  const passend = liste.filter((x) => {
    const n = teile(von(x).personName);
    return n.length > 0 && (enthaelt(n, ziel) || (n.length > 1 && enthaelt(ziel, n)));
  });
  return passend.length === 1 ? passend[0]! : null;
}

/** Der Eintrag, dessen Name am deutlichsten in der Adresse steckt („jan.jung@…“); null, wenn es keiner oder mehrere sind. */
export function eintragZurAdresse<T>(liste: T[], email: string, von: (x: T) => MitPerson): T | null {
  const vorn = (email.split("@")[0] ?? "").toLowerCase();
  if (!vorn) return null;
  // Umlaute stehen in Adressen als „mueller“, seltener als „muller“; verglichen werden beide Formen.
  const treffer = (name: string | null | undefined): number => {
    const ausgeschrieben = (name ?? "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue");
    const lang = teile(ausgeschrieben);
    return teile(name).filter((t) => t.length > 2 && vorn.includes(t)).length || lang.filter((t) => t.length > 2 && vorn.includes(t)).length;
  };
  const punkte = liste.map((x) => ({ x, n: treffer(von(x).personName) })).filter((p) => p.n > 0);
  const best = Math.max(0, ...punkte.map((p) => p.n));
  const vorne = punkte.filter((p) => p.n === best);
  return vorne.length === 1 ? vorne[0]!.x : null;
}

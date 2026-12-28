// Alter, Beteiligung und Dauer einer Person fuer die Heute-Liste (PM-2026-0090).
//
// Quelle ist der Entscheider-Abruf des Gateways (GET /v1/companies/:id/entscheider): Registerblatt
// und Gesellschafterlisten, je Person zusammengefuehrt. Hier wird nur gelesen; ein Nachholen
// fehlender Listen stoesst die Heute-Liste nie an. Ein aelteres Gateway ohne alter,
// geschaeftsfuehrerSeit und gesellschafterSeit liefert weiter die Anteile, mehr nicht.
//
// Zugeordnet wird ueber den Namen: Die personId am Eintrag ist die Kontakt-Id, die der
// Entscheider kommt aus den Stammdaten. Passen zwei Personen (Vater und Sohn), bleibt es leer.

import * as yup from "yup";
import type { Beginn, PersonAngaben } from "../../shared/person-dauer";
import { gleichePerson, personSchluessel } from "./auswahl";

export interface PersonMitAngaben {
  name: string;
  angaben: PersonAngaben;
}

const beginnSchema = yup.object({
  datum: yup.string().trim().matches(/^\d{4}-\d{2}-\d{2}/).required(),
  // Ohne Aussage gilt die vorsichtige Lesart: belegt ist nur „spaetestens seit“.
  mindestens: yup.boolean().default(true),
  quelle: yup.string().trim().max(300).nullable().optional(),
});
const zahlSchema = yup.number().strict(true).required();
const nameSchema = yup.string().strict(true).trim().min(2).max(200).required();

/** Ein Feld fuer sich pruefen: Ein unlesbarer Wert nimmt nur sich selbst weg, nicht die ganze Person. */
function lies<T>(schema: { isValidSync: (v: unknown) => boolean; cast: (v: unknown) => unknown }, v: unknown): T | null {
  if (v === null || v === undefined || !schema.isValidSync(v)) return null;
  return schema.cast(v) as T;
}

function beginn(v: unknown): Beginn | null {
  const b = lies<{ datum: string; mindestens: boolean; quelle?: string | null }>(beginnSchema, v);
  return b ? { datum: b.datum.slice(0, 10), mindestens: b.mindestens, quelle: b.quelle ?? null } : null;
}

const prozent = (v: unknown): number | null => {
  const n = lies<number>(zahlSchema, v);
  return n !== null && n > 0 && n <= 100 ? n : null;
};

/** Antwort des Entscheider-Abrufs → Personen mit Angaben; Personen ohne jede Angabe fehlen. */
export function angabenAusEntscheider(antwort: unknown): PersonMitAngaben[] {
  const roh = (antwort as { personen?: unknown } | null)?.personen;
  if (!Array.isArray(roh)) return [];
  const out: PersonMitAngaben[] = [];
  for (const x of roh as Array<Record<string, unknown> | null>) {
    const name = lies<string>(nameSchema, x?.["name"]);
    if (!x || !name) continue;
    const alter = lies<number>(zahlSchema, x["alter"]);
    const selbst = prozent(x["anteilProzent"]);
    const mittelbar = prozent(x["anteilMittelbarProzent"]);
    const angaben: PersonAngaben = {
      alter: alter !== null && alter > 0 && alter < 120 ? Math.floor(alter) : null,
      geschaeftsfuehrerSeit: beginn(x["geschaeftsfuehrerSeit"]),
      gesellschafterSeit: beginn(x["gesellschafterSeit"]),
      anteilProzent: prozent(x["anteilGesamtProzent"]) ?? selbst ?? mittelbar,
      // „mittelbar“ nur, wenn die Person ausschliesslich ueber eine andere Firma beteiligt ist.
      anteilMittelbar: selbst === null && mittelbar !== null,
    };
    if (hatAngaben(angaben)) out.push({ name, angaben });
  }
  return out;
}

export const hatAngaben = (a: PersonAngaben | null | undefined): boolean => !!a && (a.alter != null || a.geschaeftsfuehrerSeit != null || a.gesellschafterSeit != null || a.anteilProzent != null);

/** Die Angaben zu genau dieser Person; null, wenn niemand oder mehr als eine Person passt. */
export function angabenFuer(name: string, personen: PersonMitAngaben[]): PersonAngaben | null {
  const treffer = personen.filter((p) => gleichePerson({ name: p.name }, { name }));
  if (treffer.length <= 1) return treffer[0]?.angaben ?? null;
  const genau = treffer.filter((p) => personSchluessel(p.name) === personSchluessel(name));
  return genau.length === 1 ? genau[0]!.angaben : null;
}

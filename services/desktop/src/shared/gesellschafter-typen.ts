// Antworten des Gateways zu Entscheidern und Gesellschaftern (Vertrag mit
// services/db-gateway/src/lib/entscheider.ts und lib/gesellschafter-seit.ts).
//
// Aus diesen Typen entsteht auch die Liste der Ergebnisfelder, die AVA beim Bauen von Workflows
// sieht (scripts/generate-ergebnisfelder.mjs). Ein Feld, das hier fehlt, kennt AVA dort nicht;
// test:workflows vergleicht die Entscheider-Felder deshalb mit dem Gateway.

import type { Beginn } from "./person-dauer";

export interface EntscheiderPerson {
  companyId: string;
  firma: string | null;
  personId: string | null;
  name: string;
  rolle: string | null;
  istOrgan: boolean | null;
  geburtsjahr: number | null;
  /** Volle Jahre laut Geburtsdatum im Register; null = nicht bekannt oder nur das Jahr bekannt. */
  alter: number | null;
  rolleSeitJahre: number | null;
  geschaeftsfuehrerSeit: Beginn | null;
  gesellschafterSeit: Beginn | null;
  istGesellschafter: boolean | null;
  anteilProzent: number | null;
  mittelbarBeteiligt: boolean | null;
  anteilMittelbarProzent: number | null;
  beteiligt: boolean | null;
  anteilGesamtProzent: number | null;
  geschaeftsfuehrenderGesellschafter: boolean | null;
  beherrschend: boolean | null;
  linkedinVorhanden: boolean | null;
  linkedin: string | null;
  linkedinSicher: boolean | null;
  email: boolean | null;
  emailStatus: string | null;
  telefon: boolean | null;
  position: string | null;
  abweichung: { was: string; registerName: string; listenName: string; anteilProzent: number | null; ueberFirma: string | null } | null;
  kontaktName: string | null;
  hinweise: string[];
}

export interface EntscheiderStand {
  register: string;
  gesellschafterliste: string;
  kontakte: string;
}

/** Zeile der GUELTIGEN Gesellschafterliste. */
export interface GesellschafterZeile {
  id: number;
  companyId: string;
  /** Name der gehaltenen Firma (`companyId`), nur in `beteiligungen`. */
  companyName?: string | null;
  listeDatum: string;
  typ: "PERSON" | "FIRMA";
  personId: string | null;
  personName: string | null;
  geburtsjahr: number | null;
  wohnort: string | null;
  gesellschafterCompanyId: string | null;
  gesellschafterFirmaText: string | null;
  gesellschafterFirmaName?: string | null;
  anteileNummern: string | null;
  nennbetragEur: number | null;
  prozent: number | null;
  prozentGerechnet?: boolean;
  veraenderung: string | null;
  konfidenz: number;
  unsicher: boolean;
  seit?: Beginn | null;
}

/**
 * Wer in einer frueheren Gesellschafterliste stand und in der gueltigen nicht mehr. Steht bewusst
 * in einem eigenen Feld mit eigenem Aufbau, nie zwischen den Gesellschaftern.
 */
export interface EhemaligerGesellschafter {
  typ: "PERSON" | "FIRMA";
  name: string;
  personId: string | null;
  companyId: string | null;
  /** Datum der juengsten gelesenen Liste, in der er noch steht. */
  zuletztInListeVom: string;
  /** Datum der naechsten gelesenen Liste, in der er fehlt. */
  nichtMehrInListeVom: string;
  /** Anteil laut der letzten Liste mit ihm, wenn sie ihn nennt. */
  damalsProzent: number | null;
}

export interface GesellschafterAntwort {
  companyId: string;
  stand: { geprueftAt: string; listeDatum: string | null; ergebnis: string; format: string | null; modell: string | null; fehler: string | null; gruende: string[]; dokumentId: number | null } | null;
  gesellschafter: GesellschafterZeile[];
  /** Beteiligungen DIESER Firma an anderen Firmen (je aus deren gueltiger Liste). */
  beteiligungen: GesellschafterZeile[];
  veraenderungen: { vorherigeListeDatum: string } | null;
  gelesenListen?: string[];
  ehemaligeGesellschafter?: EhemaligerGesellschafter[];
}

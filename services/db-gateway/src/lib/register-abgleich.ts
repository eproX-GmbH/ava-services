// Darf ein neu gelesener Registerstand den gespeicherten ersetzen, und ist der Unterschied eine
// Aenderung im Register? (Befund vom 2027-01-02: "… ist als Geschaeftsfuehrer ausgeschieden", obwohl
// das Blatt seit 2022 unveraendert ist.)
//
// Ursache: Bietet das Portal keinen strukturierten Inhalt (SI) an, liest AVA ersatzweise den
// chronologischen Abdruck (CD). Dessen Leser verlor umbrochene Personenzeilen. Der Gateway nahm die
// kuerzere Liste als neuen Stand und meldete die Fehlenden als ausgeschieden.
//
// Der Massstab ist das Registerblatt selbst: Jede Aenderung dort ist eine Eintragung mit Tag. Steht
// seit dem letzten Lesen keine neuere Eintragung im Blatt, hat sich nichts geaendert, und ein
// Unterschied sagt nur etwas ueber das Lesen. Daraus folgt:
//   * Ohne neuere Eintragung entsteht nie eine Meldung, gleich aus welcher Quelle.
//   * Der SI ist die massgebliche Quelle. Er ersetzt den Stand immer, ohne neuere Eintragung still.
//   * Der Abdruck ersetzt einen vorhandenen Stand nur mit neuerer Eintragung, und nur wenn der Leser
//     bestaetigt, dass er jede Person zuordnen konnte ("vollstaendig"). Sonst ergaenzt er, was fehlt.
//   * Ein vollstaendiger Abdruck darf ausserdem eine Personenliste still berichtigen, die keine Rollen
//     kennt: Sie stammt selbst aus einem Abdruck oder aus der Zeit, bevor Rollen gespeichert wurden.
//
// Gilt fuer deutsche Registerblaetter. Andere Laender liefern ihre Leitung aus anderen Quellen, und
// "letzte Eintragung" bedeutet dort etwas anderes oder fehlt.
//
// Reine Funktionen ohne DB, damit testbar (test:register-abgleich).

export type RegisterQuelle = "si" | "cd";

export interface AbgleichErgebnis {
  /** Personenliste ersetzen oder die gespeicherte behalten (Bestelldaten werden dann nur ergaenzt). */
  personen: "ersetzen" | "behalten";
  /** Name, Rechtsform, Anschrift … ersetzen oder nur leere Felder fuellen. */
  stammdaten: "ersetzen" | "ergaenzen";
  /** Abweichungen sind Aenderungen im Register: Ereignis und sichtbarer Verlauf. Sonst Berichtigung ohne Meldung. */
  melden: boolean;
  grund: "erststand" | "anderes-register" | "neue-eintragung" | "eintragung-unbekannt" | "keine-neue-eintragung" | "abdruck-unvollstaendig";
}

/** Firmen ohne deutsches Registerblatt (Laender-Register, Firmen nur mit Website). */
export const KEIN_DEUTSCHES_BLATT_RE = /^(UK|AT|CH|NO|FI|WEB)_/;
const TAG_MS = 86_400_000;
/** So lange kann eine Eintragung im Portal auf sich warten lassen, ohne dass AVA sie beim Lesen sah. */
const PORTAL_VERZUG_TAGE = 30;

/**
 * Tag als ISO-Datum. Altzeilen tragen teils die Ortszeit ihres Schreibers (Mitternacht in Berlin ist
 * 22 oder 23 Uhr UTC am Vortag); zwei Stunden Zuschlag bringen sie auf den gemeinten Tag.
 */
export function registerTag(v: Date | string | null | undefined): string | null {
  if (v == null || v === "") return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? new Date(t + 2 * 3_600_000).toISOString().slice(0, 10) : null;
}

/**
 * Quelle eines Ergebnisses. Neue Leser nennen sie. Aeltere Apps nicht: Ihr Ergebnis stammt aus dem
 * Abdruck, wenn es dessen Angaben traegt (gelesener Abdruck, Amt je Person), aber zu keiner Person das
 * Feld fuer die Rolle. Der Leser des SI schickt es immer mit, auch leer.
 */
export function registerQuelle(r: {
  quelle?: unknown;
  abdruckGelesenAm?: unknown;
  managingDirectors?: Array<{ rolle?: unknown; rollenCode?: unknown; bestelltAmt?: unknown }> | null;
}): RegisterQuelle {
  if (r.quelle === "si" || r.quelle === "cd") return r.quelle;
  const personen = Array.isArray(r.managingDirectors) ? r.managingDirectors : [];
  const mitRolle = personen.some((p) => p && (p.rolle !== undefined || p.rollenCode !== undefined));
  const ausAbdruck = Boolean(r.abdruckGelesenAm) || personen.some((p) => p?.bestelltAmt != null);
  return ausAbdruck && !mitRolle ? "cd" : "si";
}

export function registerAbgleich(e: {
  companyId: string;
  /** Gespeicherter Stand; null = Firma wird zum ersten Mal gespeichert. */
  alt: { letzteEintragung: Date | string | null; gelesenAm: Date | string | null; rollenBekannt: boolean } | null;
  neu: { letzteEintragung: Date | string | null; quelle: RegisterQuelle; vollstaendig: boolean };
}): AbgleichErgebnis {
  const ersetzen = { personen: "ersetzen", stammdaten: "ersetzen" } as const;
  if (!e.alt) return { ...ersetzen, melden: true, grund: "erststand" };
  if (KEIN_DEUTSCHES_BLATT_RE.test(e.companyId)) return { ...ersetzen, melden: true, grund: "anderes-register" };

  const alt = registerTag(e.alt.letzteEintragung);
  const neu = registerTag(e.neu.letzteEintragung);
  const gelesen = e.alt.gelesenAm ? new Date(e.alt.gelesenAm).getTime() : NaN;
  // ja: im Blatt steht seit dem letzten Lesen etwas Neues. nein: sicher nicht. unbekannt: nicht entscheidbar.
  let neuere: "ja" | "nein" | "unbekannt";
  if (alt && neu) {
    // Gleicher Tag, und AVA las an diesem oder am naechsten Tag: Eine zweite Eintragung desselben Tags ist moeglich.
    const amSelbenTag = neu === alt && Number.isFinite(gelesen) && gelesen < Date.parse(neu) + 2 * TAG_MS;
    neuere = neu > alt ? "ja" : amSelbenTag ? "unbekannt" : "nein";
  } else {
    neuere = neu && Number.isFinite(gelesen) && Date.parse(neu) < gelesen - PORTAL_VERZUG_TAGE * TAG_MS ? "nein" : "unbekannt";
  }
  const grund = neuere === "ja" ? "neue-eintragung" : neuere === "nein" ? "keine-neue-eintragung" : "eintragung-unbekannt";

  if (e.neu.quelle === "si") return { ...ersetzen, melden: neuere !== "nein", grund };
  if (!e.neu.vollstaendig) return { personen: "behalten", stammdaten: "ergaenzen", melden: false, grund: "abdruck-unvollstaendig" };
  if (neuere === "ja") return { ...ersetzen, melden: true, grund };
  return { personen: e.alt.rollenBekannt ? "behalten" : "ersetzen", stammdaten: "ergaenzen", melden: false, grund };
}

const leer = (v: unknown): boolean => v == null || (typeof v === "string" && v.trim() === "");

/**
 * Gespeicherten Stand behalten und nur leere Felder aus dem Ergebnis fuellen. Die Registerdaten bleiben
 * in jedem Fall die gespeicherten: Wer die neue Eintragung vermerkte, ohne sie uebernommen zu haben,
 * hielte die naechste richtige Lesung fuer unveraendert.
 */
export function standErgaenzen<
  T extends {
    name: string; legalForm: string; street: string; houseNumber: string; zipCode: string; city: string;
    foundingYear?: number | null; corporatePurpose?: string | null; shareCapital?: number | null;
    lastRegisterEntry?: string | null; lastRegisterModification?: string | null;
  },
>(
  neu: T,
  alt: {
    name: string | null; legalForm: string | null; street: string | null; houseNumber: string | null; zipCode: string | null; city: string | null;
    foundingYear: number | null; corporatePurpose: string | null; shareCapital: string | null;
    lastRegisterEntry: Date | null; lastRegisterModification: Date | null;
  },
): T {
  const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);
  // Die Anschrift gilt als Ganzes: Strasse, Nummer, PLZ und Ort nie aus zwei Staenden mischen.
  const anschriftDa = !leer(alt.street) || !leer(alt.zipCode);
  return {
    ...neu,
    name: leer(alt.name) ? neu.name : alt.name!,
    legalForm: leer(alt.legalForm) ? neu.legalForm : alt.legalForm!,
    ...(anschriftDa ? { street: alt.street ?? "", houseNumber: alt.houseNumber ?? "", zipCode: alt.zipCode ?? "", city: alt.city ?? "" } : {}),
    foundingYear: alt.foundingYear ?? neu.foundingYear ?? null,
    corporatePurpose: leer(alt.corporatePurpose) ? (neu.corporatePurpose ?? null) : alt.corporatePurpose,
    shareCapital: leer(alt.shareCapital) ? (neu.shareCapital ?? null) : Number(alt.shareCapital),
    lastRegisterEntry: iso(alt.lastRegisterEntry),
    lastRegisterModification: iso(alt.lastRegisterModification),
  };
}

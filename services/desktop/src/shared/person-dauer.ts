// Alter, Beteiligung und Dauer einer Person (B34, PM-2026-0090 bis 0092).
//
// EINE Berechnung und EINE Schreibweise fuer Heute-Liste, Firmenseite (Personen), Verflechtungen
// und Chat. Die Werte kommen vom Gateway (Entscheider bzw. Gesellschafter einer Firma):
//   * alter                  volle Jahre aus dem Geburtsdatum im Register, nie geschaetzt
//   * geschaeftsfuehrerSeit  Bestellung laut Register; mindestens = nur die fruehste Nennung ist belegt
//   * gesellschafterSeit     aelteste Gesellschafterliste, seit der die Person ohne Unterbrechung
//                            genannt ist. Immer mindestens: Eine Liste belegt nur, dass sie spaetestens
//                            da beteiligt war, nie den Tag des Eintritts.
// Was nicht bekannt ist, bleibt null und wird einzeln weggelassen.

/** Beginn einer Rolle oder Beteiligung. */
export interface Beginn {
  /** JJJJ-MM-TT */
  datum: string;
  /** true = belegt ist nur, dass es spaetestens an diesem Tag begonnen hatte. */
  mindestens: boolean;
  /** Woher die Angabe stammt, in Klartext (fuer den Tooltip). */
  quelle?: string | null;
}

/** Angaben zu einer Person, wie sie auf Karten stehen. */
export interface PersonAngaben {
  alter?: number | null;
  geschaeftsfuehrerSeit?: Beginn | null;
  gesellschafterSeit?: Beginn | null;
  /** Anteil in Prozent; mittelbar = ueber eine zwischengeschaltete Firma. */
  anteilProzent?: number | null;
  anteilMittelbar?: boolean;
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** Volle Jahre zwischen einem Tag und heute; null bei unlesbarem oder kuenftigem Datum. */
export function volleJahreSeit(datum: string | null | undefined, heute: Date = new Date()): number | null {
  const m = ISO_RE.exec(datum ?? "");
  if (!m) return null;
  const [j, mo, t] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let jahre = heute.getFullYear() - j;
  if (heute.getMonth() + 1 < mo || (heute.getMonth() + 1 === mo && heute.getDate() < t)) jahre -= 1;
  return jahre >= 0 && jahre < 120 ? jahre : null;
}

/** „02.10.2024“ */
export function tagText(datum: string | null | undefined): string | null {
  const m = ISO_RE.exec(datum ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null;
}

/**
 * „seit 12 Jahren“, „seit mindestens 12 Jahren“, unter einem Jahr „seit Mai 2026“ bzw.
 * „mindestens seit Mai 2026“. null ohne verwertbares Datum.
 */
export function dauerText(b: Beginn | null | undefined, heute: Date = new Date()): string | null {
  if (!b) return null;
  const jahre = volleJahreSeit(b.datum, heute);
  const m = ISO_RE.exec(b.datum);
  if (jahre === null || !m) return null;
  if (jahre === 0) return `${b.mindestens ? "mindestens " : ""}seit ${MONATE[Number(m[2]) - 1] ?? ""} ${m[1]}`.replace(/\s+/g, " ");
  return `seit ${b.mindestens ? "mindestens " : ""}${jahre} ${jahre === 1 ? "Jahr" : "Jahren"}`;
}

/** „50 %“, „33,33 %“ */
export function anteilText(prozent: number | null | undefined): string | null {
  if (typeof prozent !== "number" || !Number.isFinite(prozent) || prozent <= 0) return null;
  return `${prozent.toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`;
}

/** Erklaerung fuer den Tooltip: Tag und Quelle. */
export function beginnBeleg(b: Beginn | null | undefined): string | null {
  const t = tagText(b?.datum);
  if (!b || !t) return null;
  return `${b.mindestens ? "Erstmals nachgewiesen am" : "Beginn am"} ${t}${b.quelle ? ` (${b.quelle})` : ""}`;
}

/** Die Angaben als kurze Teile in fester Reihenfolge; Unbekanntes fehlt einzeln. */
export function angabenTeile(a: PersonAngaben | null | undefined, heute: Date = new Date()): Array<{ art: "alter" | "gesellschafter" | "geschaeftsfuehrer" | "anteil"; text: string; beleg: string | null }> {
  if (!a) return [];
  const teile: ReturnType<typeof angabenTeile> = [];
  if (typeof a.alter === "number" && a.alter > 0) teile.push({ art: "alter", text: `${a.alter} Jahre`, beleg: "Alter laut Register" });
  const ges = dauerText(a.gesellschafterSeit, heute);
  if (ges) teile.push({ art: "gesellschafter", text: `Gesellschafter ${ges}`, beleg: beginnBeleg(a.gesellschafterSeit) });
  const gf = dauerText(a.geschaeftsfuehrerSeit, heute);
  if (gf) teile.push({ art: "geschaeftsfuehrer", text: `Geschäftsführer ${gf}`, beleg: beginnBeleg(a.geschaeftsfuehrerSeit) });
  const anteil = anteilText(a.anteilProzent);
  if (anteil) teile.push({ art: "anteil", text: `${anteil} ${a.anteilMittelbar ? "mittelbar beteiligt" : "beteiligt"}`, beleg: "Laut Gesellschafterliste" });
  return teile;
}

/** Altersgrenze in vollen Jahren, beide Seiten einschliesslich. */
export interface Altersgrenze {
  mindestens?: number | null;
  hoechstens?: number | null;
}

/**
 * Liegt eine Person in der Altersgrenze? Mit vollem Geburtsdatum (`alter`) genau. Nennt das Register
 * nur das Jahr, sind zwei Alter moeglich; es zaehlt, wenn beide auf derselben Seite der Grenze liegen
 * (PM 2027-01-01: Jahrgang 1955 bei "hoechstens 59" ist eindeutig). "offen" = nicht entscheidbar.
 */
export function inAltersgrenze(person: { alter?: number | null; geburtsjahr?: number | null }, grenze: Altersgrenze, heute: Date = new Date()): "ja" | "nein" | "offen" {
  let moeglich: number[];
  if (typeof person.alter === "number") moeglich = [person.alter];
  else if (typeof person.geburtsjahr === "number") {
    const hoechstes = heute.getFullYear() - person.geburtsjahr;
    moeglich = heute.getMonth() === 11 && heute.getDate() === 31 ? [hoechstes] : [hoechstes - 1, hoechstes];
  } else return "offen";
  const passt = moeglich.map((a) => (grenze.mindestens == null || a >= grenze.mindestens) && (grenze.hoechstens == null || a <= grenze.hoechstens));
  return passt.every(Boolean) ? "ja" : passt.some(Boolean) ? "offen" : "nein";
}

/** "zwischen 30 und 59 Jahren", "höchstens 59 Jahre", "mindestens 30 Jahre". */
export function altersgrenzeText(g: Altersgrenze): string {
  if (g.mindestens != null && g.hoechstens != null) return `zwischen ${g.mindestens} und ${g.hoechstens} Jahren`;
  return g.hoechstens != null ? `höchstens ${g.hoechstens} Jahre` : `mindestens ${g.mindestens} Jahre`;
}

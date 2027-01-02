// Zeitplan der Workflows: wann ein Zeit-Trigger faellig ist. Rein, ohne Speicher und Uhr,
// damit die Regeln pruefbar bleiben (scripts/test-workflow-zeitplan.mts).
//
// Uhrzeit-Termine (at, z. B. "08:00", mit Wochentagen):
//   - Ohne Nachholen (Standard, Entscheidung 2026-09-09) startet ein Termin nur, wenn AVA in den
//     ersten 20 Minuten danach laeuft.
//   - Mit `nachholen` (Joyce 2026-12-17) startet ein versaeumter Termin, sobald AVA am selben Tag
//     laeuft. Cut-off ist Mitternacht: Ein Termin von gestern wird nie nachgeholt. Auch eine
//     Runde, die mitten drin abbrach (App beendet), laeuft am selben Tag weiter; die Firmen,
//     die schon dran waren, ueberspringt der Planer wie bisher.
//   - Nachgeholt wird nur ein Termin, zu dem der Workflow schon so eingestellt war: Wer ihn um
//     9 Uhr anlegt, aendert oder einschaltet, loest damit nicht sofort den 8-Uhr-Termin aus.
// Intervalle (intervalMinutes) holen ohnehin nach: faellig ist, was laenger als das Intervall
// nicht lief. Fuer sie aendert sich nichts.

import type { WorkflowTrigger } from "../../shared/workflow-types";

export type ZeitplanTrigger = Extract<WorkflowTrigger, { kind: "schedule" }>;

/** Fenster nach der Uhrzeit, in dem ein Termin ohne Nachholen noch startet. */
export const AT_FENSTER_MS = 20 * 60_000;
/**
 * Die Lead-Pruefung einer Kontaktstrecke wartet nicht auf ihren Takt: So oft wird nachgesehen, ob ein
 * Lead weiterkommt. Sonst laegen die Daten eines Abrufs bis zum naechsten Lauf (Standard eine Stunde)
 * unbeachtet, und die Abfragen am Registerportal blieben liegen (Joyce 2027-01-02).
 */
export const PRUEFRUNDE_MS = 5 * 60_000;
/** Pause nach einer nicht lesbaren Firmenquelle, bevor das Nachholen es erneut versucht. */
export const QUELLE_PAUSE_MS = 15 * 60_000;

/** Stand der juengsten Runde eines Uhrzeit-Termins (Datei state/<id>.zeitplan.json). */
export interface ZeitplanStand {
  /** Termin dieser Runde (ISO). */
  termin: string;
  /** Alle Firmen der Runde wurden angestossen, oder es gab nichts zu tun. */
  fertig: boolean;
  /** Firmenquelle war nicht lesbar (ISO); danach eine Pause, dann neuer Versuch. */
  fehlerAt?: string;
}

export interface ZeitplanLage {
  jetzt: Date;
  /** Start der juengsten Ausfuehrung des Workflows in ms (0 ohne). Nur bei Bedarf gelesen. */
  letzterStart: () => number;
  stand: ZeitplanStand | null;
  /** Letzte Aenderung der Definition (ISO). */
  geaendertAt: string;
}

export interface Faelligkeit {
  faellig: boolean;
  /** Heutiger Termin (nur bei Uhrzeit-Triggern, wenn heute einer ist und er vorbei ist). */
  termin?: Date;
  /** Der Lauf startet ausserhalb des 20-Minuten-Fensters, also als Nachholen. */
  nachgeholt?: boolean;
}

/**
 * Prueft dieser Zeitplan die Leads einer Strecke? Nur mit einem Takt bis zu einer Stunde: Wer
 * seltener oder nur an bestimmten Tagen pruefen laesst, hat das so gewollt.
 */
export function istLeadPruefung(t: WorkflowTrigger): boolean {
  if (t.kind !== "schedule" || !t.intervalMinutes || t.intervalMinutes > 60 || (t.weekdays?.length ?? 0) > 0) return false;
  const q = t.companySource;
  return q?.kind === "strecke" && !!q.streckeId && !q.stufe && (q.status ?? "pruefung") === "pruefung";
}

/** Heutiger Termin eines Uhrzeit-Triggers (lokale Zeit) oder null (Intervall, kein at, falscher Wochentag). */
export function heutigerTermin(t: ZeitplanTrigger, jetzt: Date): Date | null {
  if (t.intervalMinutes || !t.at) return null;
  const [hh, mm] = t.at.split(":").map(Number);
  const d = new Date(jetzt.getTime());
  d.setHours(hh ?? 0, mm ?? 0, 0, 0);
  if (t.weekdays && t.weekdays.length > 0 && !t.weekdays.includes(d.getDay())) return null;
  return d;
}

export function zeitplanFaellig(t: ZeitplanTrigger, lage: ZeitplanLage): Faelligkeit {
  const jetztMs = lage.jetzt.getTime();
  if (t.intervalMinutes) return { faellig: jetztMs - lage.letzterStart() >= t.intervalMinutes * 60_000 };
  const termin = heutigerTermin(t, lage.jetzt);
  if (!termin || jetztMs < termin.getTime()) return { faellig: false };
  const ms = termin.getTime();
  const runde = lage.stand && Date.parse(lage.stand.termin) === ms ? lage.stand : null;
  // Die Runde dieses Termins ist durch: nichts mehr zu tun bis zum naechsten Termin.
  if (runde?.fertig) return { faellig: false, termin };
  const imFenster = jetztMs - ms < AT_FENSTER_MS;

  if (!t.nachholen) return { faellig: imFenster && lage.letzterStart() < ms, termin };

  if (runde) {
    // Begonnen, aber nicht fertig (App mitten in der Runde beendet oder Quelle nicht lesbar).
    if (runde.fehlerAt && jetztMs - Date.parse(runde.fehlerAt) < QUELLE_PAUSE_MS) return { faellig: false, termin };
    return { faellig: true, termin, nachgeholt: !imFenster };
  }
  if (lage.letzterStart() >= ms) return { faellig: false, termin };
  if (imFenster) return { faellig: true, termin };
  // Nachholen nur fuer einen Termin, zu dem der Workflow schon so eingestellt war.
  if (Date.parse(lage.geaendertAt) > ms) return { faellig: false, termin };
  return { faellig: true, termin, nachgeholt: true };
}

/** Naechster Start (ISO) fuer Workflow-Karte und Heute-Liste; ein ausstehender Termin startet „jetzt“. */
export function naechsterZeitplanStart(t: ZeitplanTrigger, lage: ZeitplanLage): string | null {
  const jetztMs = lage.jetzt.getTime();
  if (t.intervalMinutes) {
    const letzter = lage.letzterStart();
    const basis = letzter > 0 ? letzter : jetztMs;
    return new Date(Math.max(jetztMs, basis + t.intervalMinutes * 60_000)).toISOString();
  }
  if (!t.at) return null;
  if (zeitplanFaellig(t, lage).faellig) return lage.jetzt.toISOString();
  const [hh, mm] = t.at.split(":").map(Number);
  for (let i = 0; i < 8; i++) {
    const kandidat = new Date(jetztMs);
    kandidat.setDate(kandidat.getDate() + i);
    kandidat.setHours(hh ?? 0, mm ?? 0, 0, 0);
    if (kandidat.getTime() <= jetztMs) continue;
    if (t.weekdays && t.weekdays.length > 0 && !t.weekdays.includes(kandidat.getDay())) continue;
    return kandidat.toISOString();
  }
  return null;
}

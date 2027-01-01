// Wiedervorlage der Heute-Liste (PM-2026-0094): EINE Rechnung fuer Fenster, Dienst und Chat.
//
// Zurueckgestellt wird immer auf einen TAG, nie auf eine Uhrzeit: Der Eintrag steht ab 00:00 Uhr
// Ortszeit des Rechners wieder auf der Liste. Bis v0.1.1025 galt „Morgen“ ab 9 Uhr, „Naechste
// Woche“ ab Montag 9 Uhr und „Nicht erreicht“ genau 24 Stunden spaeter (auch am Wochenende).
//
// Werktag heisst hier Montag bis Freitag. Feiertage kennt AVA nicht (es gibt im Code keinen
// Feiertagskalender, und sie haengen vom Bundesland ab); die Oberflaeche nennt den Tag, damit
// das niemanden ueberrascht.

/** 00:00 Uhr Ortszeit, `tage` Kalendertage nach heute (rechnet ueber Monats- und Zeitumstellung richtig). */
export function inTagenAb(tage: number, jetzt: Date = new Date()): Date {
  return new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() + tage, 0, 0, 0, 0);
}

/** „Morgen wieder“: naechster Kalendertag, auch wenn das ein Samstag ist. */
export const morgenAb = (jetzt: Date = new Date()): Date => inTagenAb(1, jetzt);

/** „Nächste Woche“: der kommende Montag (an einem Montag der in sieben Tagen). */
export const naechsteWocheAb = (jetzt: Date = new Date()): Date => inTagenAb((8 - jetzt.getDay()) % 7 || 7, jetzt);

/** „Nicht erreicht“: naechster Werktag, Montag bis Freitag. */
export function naechsterWerktagAb(jetzt: Date = new Date()): Date {
  const tag = jetzt.getDay();
  return inTagenAb(tag === 5 ? 3 : tag === 6 ? 2 : 1, jetzt);
}

/** 00:00 Uhr Ortszeit des Tages, in den ein Zeitpunkt faellt. */
export const tagesbeginn = (t: Date): Date => new Date(t.getFullYear(), t.getMonth(), t.getDate(), 0, 0, 0, 0);

const WOCHENTAGE = ["So.", "Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa."];

/** „Di., 29.12.“; in einem anderen Jahr mit Jahreszahl. */
export function terminTag(d: Date, jetzt: Date = new Date()): string {
  const jahr = d.getFullYear() !== jetzt.getFullYear() ? String(d.getFullYear()) : "";
  return `${WOCHENTAGE[d.getDay()]}, ${d.getDate()}.${d.getMonth() + 1}.${jahr}`;
}

/** Der eine Satz nach „Alle Anrufe auf morgen“ (PM-2027-0124), gleich in Liste, Chat und Web-App. */
export function sammelText(r: { verschoben: number; nichtMehrOffen: number; wiederAb: string; fehler?: string }, jetzt: Date = new Date()): string {
  if (r.fehler) return r.fehler;
  const rest = r.nichtMehrOffen > 0 ? ` ${r.nichtMehrOffen === 1 ? "Ein Anruf war" : `${r.nichtMehrOffen} Anrufe waren`} schon nicht mehr offen.` : "";
  if (r.verschoben === 0) return `Kein Anruf verschoben.${rest}`;
  const wann = terminText(new Date(r.wiederAb), jetzt);
  return `${r.verschoben === 1 ? "Ein Anruf steht" : `${r.verschoben} Anrufe stehen`} ${wann}, wieder auf der Liste.${rest}`;
}

/** „ab Di., 29.12., 0 Uhr“ */
export function terminText(d: Date, jetzt: Date = new Date()): string {
  const uhr = d.getMinutes() === 0 ? `${d.getHours()} Uhr` : `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")} Uhr`;
  return `ab ${terminTag(d, jetzt)}, ${uhr}`;
}

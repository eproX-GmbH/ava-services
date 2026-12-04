// Zeitbezug von Kontakt-Meldungen (routes/v1/alerts-neuheiten.ts): Welcher Beginn
// belegt, dass eine Aenderung aktuell ist?

/**
 * Beginn, der als Beleg fuer Aktualitaet zaehlt. Bei einem Funktionswechsel ist das der
 * Beginn der (neuen) Position. Bei einem Arbeitgeberwechsel kennt AVA nur den Beginn der
 * ALTEN Stelle; der sagt nichts darueber, wann die Person gegangen ist. Dort gibt es
 * deshalb keinen Beginn, und es zaehlt allein der beobachtete Uebergang.
 */
export function beginnFuerZeitbezug<T>(typ: string, startDate: T | null | undefined): T | null {
  return typ === "employer-changed" ? null : (startDate ?? null);
}

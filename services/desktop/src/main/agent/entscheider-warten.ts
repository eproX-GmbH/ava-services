// company_entscheider: Warten auf nachgeholte Registerdaten (Umsetzungskatalog 2026-12-13, B16).
//
// Das Werkzeug stoesst beim Gateway an, was fuer das Urteil "geschaeftsfuehrender Gesellschafter"
// fehlt (Registerblatt oder Rollen, Gesellschafterliste, Listen der Holdings), und fragt danach
// im Takt nach. Hier steht nur die Entscheidung, ob sich weiteres Warten lohnt; reine Funktionen
// ohne Netz, damit sie sich pruefen lassen.
//
// Vorher bekam ein Workflow sofort "nicht entscheidbar": Sein Schritt wartet auf die Stufen
// Handelsregister und Kontakte, und die sind bei Firmen aus dem Altbestand laengst fertig.

export interface EntscheiderLuecken {
  register?: boolean;
  gesellschafterliste?: boolean;
  kette?: Array<{ companyId: string; name?: string }>;
  laeuft?: boolean;
  ketteLaeuft?: string[];
}

/** Takt der Nachfrage beim Gateway. */
export const TAKT_MS = 15_000;
/**
 * Anlauf: So lange gilt ein angestossener Abruf als unterwegs, auch wenn der Gateway ihn noch
 * nicht als laufend zeigt (master-data legt den Vorgang erst an).
 */
export const ANLAUF_MS = 75_000;
/** Im Chat kurz warten: Der Nutzer sitzt davor, die Antwort nennt den laufenden Abruf. */
export const FRIST_CHAT_MIN = 1.5;
/** Im Workflow lohnt Geduld: Eine Liste samt Holding dauert wenige Minuten, bei vollem Stundenfenster des Portals laenger. */
export const FRIST_WORKFLOW_MIN = 15;
export const FRIST_MAX_MIN = 60;

/** Frist in Millisekunden; `gewuenscht` (Minuten) schlaegt den Standard, begrenzt auf 0 bis 60. */
export function warteFristMs(gewuenscht: number | undefined | null, imChat: boolean): number {
  const min = typeof gewuenscht === "number" && Number.isFinite(gewuenscht) ? gewuenscht : imChat ? FRIST_CHAT_MIN : FRIST_WORKFLOW_MIN;
  return Math.round(Math.min(FRIST_MAX_MIN, Math.max(0, min)) * 60_000);
}

/** Fehlt etwas, das sich nachholen laesst? */
export function hatLuecke(l: EntscheiderLuecken | undefined | null): boolean {
  return !!l && (l.register === true || l.gesellschafterliste === true || (l.kette ?? []).length > 0);
}

/**
 * Lohnt weiteres Warten?
 *   * Ein Abruf fuer die Firma selbst ist offen: ja.
 *   * Fuer eine angestossene Firma der Kette ist ein Lauf offen und ihre Liste fehlt noch: ja.
 *   * Eben angestossen, die Luecke besteht noch, der Lauf ist noch nicht sichtbar: ja, im Anlauf.
 *   * Die Firma selbst eben angestossen und jemand ist noch unentschieden: ja, im Anlauf, auch
 *     ohne gemeldete Luecke. Nach einem Anstoss wegen fehlender Rollen vermerkt der Gateway die
 *     Anforderung; bis der Lauf sichtbar ist, meldet die Leseroute weder Luecke noch "laeuft"
 *     (derselbe Stand wie nach einem Abruf, der keine Rolle brachte). Befund der Staging-Probe
 *     vom 2026-12-15: Das Werkzeug gab in diesem Fenster sofort "nicht entscheidbar" zurueck.
 *   * Sonst nein: Der Lauf ist zu Ende. Besteht die Luecke weiter, ist der Abruf gescheitert,
 *     und weiteres Warten aendert daran nichts.
 *
 * `unentschieden`: Steht im Ergebnis noch eine Person ohne Urteil? Ohne Angabe gilt ja.
 */
export function nochOffen(
  l: EntscheiderLuecken | undefined | null,
  companyId: string,
  angestossen: ReadonlySet<string>,
  seitAnstossMs: number,
  unentschieden = true,
): boolean {
  if (!l) return false;
  if (l.laeuft === true) return true;
  if (unentschieden && angestossen.has(companyId) && seitAnstossMs < ANLAUF_MS) return true;
  const kette = (l.kette ?? []).map((k) => k.companyId);
  const laeuft = new Set(l.ketteLaeuft ?? []);
  if (kette.some((id) => angestossen.has(id) && laeuft.has(id))) return true;
  const eigeneLuecke = (l.register === true || l.gesellschafterliste === true) && angestossen.has(companyId);
  const kettenLuecke = kette.some((id) => angestossen.has(id));
  return (eigeneLuecke || kettenLuecke) && seitAnstossMs < ANLAUF_MS;
}

/** Satz fuer das Ergebnis, wenn nach der Frist noch etwas unterwegs ist oder fehlt. */
export function wartenHinweis(l: EntscheiderLuecken | undefined | null, unterwegs: boolean): string | null {
  if (unterwegs) return "Die fehlenden Registerdaten werden gerade abgerufen. In einigen Minuten erneut fragen; bis dahin ist „nicht entscheidbar“ kein Nein.";
  if (hatLuecke(l)) return "Für ein sicheres Urteil fehlen weiter Registerdaten; die Gründe stehen in den Hinweisen. AVA versucht es später von selbst erneut.";
  return null;
}

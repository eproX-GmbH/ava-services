// Wirkungsklasse „Versand“ (docs/PLAN_KONTAKTSTRECKE.md, Entscheidung E2):
// Werkzeuge, die etwas nach aussen schicken (Mail, Brief ueber einen Dienst).
//
// Standard bleibt, wie es war: Freigabeliste, „Immer erlauben“ und selbststaendige
// Workflows duerfen senden (Joyce 2026-11-09). Schaltet die Organisation
// „Versand ohne Einzelfreigabe“ ab (`versand.selbststaendig` = false), braucht
// jeder Versand eine eigene Freigabe: nicht dauerhaft erteilbar, nicht ueber den
// Chat-Modus, nicht im selbststaendigen Workflow, nicht als Sammelfreigabe.
// Einzelne Werkzeuge koennen das unabhaengig von der Organisation verlangen
// (`immerEinzeln`, z. B. Briefversand: kostet Geld und laesst sich nicht zurueckholen).

import { featureEnabled } from "../org-policy";

interface Eintrag {
  immerEinzeln: boolean;
}

const WERKZEUGE = new Map<string, Eintrag>([
  ["mail_send", { immerEinzeln: false }],
  ["mail_reply", { immerEinzeln: false }],
  ["mail_forward", { immerEinzeln: false }],
]);

/** Ein Werkzeug als Versand melden (Dienst-Vorlagen, Briefdienst). */
export function versandWerkzeugMelden(name: string, opts: { immerEinzeln?: boolean } = {}): void {
  WERKZEUGE.set(name, { immerEinzeln: opts.immerEinzeln === true });
}

export function versandWerkzeugVergessen(name: string): void {
  if (name === "mail_send" || name === "mail_reply" || name === "mail_forward") return;
  WERKZEUGE.delete(name);
}

export function istVersandWerkzeug(name: string | undefined | null): boolean {
  return !!name && WERKZEUGE.has(name);
}

/** Verlangt die Organisation fuer jeden Versand eine eigene Freigabe? */
export function einzelfreigabePflicht(): boolean {
  return !featureEnabled("versand.selbststaendig");
}

/**
 * true = dieser Aufruf braucht eine eigene Freigabe durch den Menschen, die sich
 * weder dauerhaft erteilen noch durch einen Modus ersetzen laesst.
 */
export function versandStreng(name: string | undefined | null): boolean {
  if (!name) return false;
  const e = WERKZEUGE.get(name);
  if (!e) return false;
  return e.immerEinzeln || einzelfreigabePflicht();
}

/** Text fuer den Fall, dass niemand gefragt werden kann. */
export const VERSAND_OHNE_RUECKFRAGE =
  "Dieser Versand braucht eine eigene Freigabe durch den Menschen, und hier kann gerade niemand gefragt werden. " +
  "Nichts wurde verschickt. Lege stattdessen einen Entwurf an oder bitte den Nutzer, es im Chat freizugeben.";

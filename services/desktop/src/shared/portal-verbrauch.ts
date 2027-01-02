// Abfragen dieses Rechners an handelsregister.de, zusammengezaehlt aus dem gemeinsamen Abfragebuch
// (main/register-delta/portal-buch.ts, PM-2026-0101). Texte fuer Einstellungen und Chat.

export interface PortalVerbrauch {
  /** Beantwortete und laufende Abfragen der letzten Stunde, alle Zwecke zusammen. */
  gesamt: number;
  /** Was AVA je Stunde und Rechner einplant (PORTAL_JE_STUNDE). */
  grenze: number;
  /** register = Registerblaetter der eigenen Firmen, liste = Gesellschafterlisten, suche = Live-Suche, pflege = Mithelfen. */
  jeZweck: { register: number; liste: number; suche: number; pflege: number };
  /** Gesellschafterlisten, die auf freie Abfragen warten. */
  listenWarten: number;
  /** Eigene Importe brauchen das Portal gerade; die Stammdatenpflege wartet so lange. */
  importAktiv: boolean;
}

/** Ein Satz je Aussage, z. B. "Registerabfragen in der letzten Stunde: 34 von 120 (…)."; null, wenn es nichts zu sagen gibt. */
export function portalVerbrauchText(p: PortalVerbrauch | null | undefined): string | null {
  if (!p) return null;
  const saetze: string[] = [];
  if (p.gesamt > 0) {
    const teile = [
      p.jeZweck.register > 0 ? `Registerblätter deiner Firmen ${p.jeZweck.register}` : "",
      p.jeZweck.liste > 0 ? `Gesellschafterlisten ${p.jeZweck.liste}` : "",
      p.jeZweck.suche > 0 ? `Live-Suche ${p.jeZweck.suche}` : "",
      p.jeZweck.pflege > 0 ? `Stammdatenpflege ${p.jeZweck.pflege}` : "",
    ].filter(Boolean);
    const menge = p.gesamt > p.grenze ? `${p.gesamt}, eingeplant sind ${p.grenze}` : `${p.gesamt} von ${p.grenze}`;
    saetze.push(`Registerabfragen in der letzten Stunde: ${menge} (${teile.join(", ")}).`);
  }
  if (p.listenWarten > 0) {
    saetze.push(p.listenWarten === 1 ? "Eine Gesellschafterliste wartet auf freie Abfragen." : `${p.listenWarten} Gesellschafterlisten warten auf freie Abfragen.`);
  }
  return saetze.length > 0 ? saetze.join(" ") : null;
}

// Was das Abfragebuch dieses Rechners fuer die Lead-Pruefung der Kontaktstrecken hergibt.
//
// Das Gateway stoesst die Registerabrufe einer Strecke an, der Rechner des Mitglieds fuehrt sie aus.
// Nur er weiss, wie viele Abfragen das Registerportal in der letzten Stunde beantwortet hat (Ausfaelle
// zaehlen nicht, register-delta/portal-buch.ts). Deshalb nennt er dem Gateway den Spielraum, statt dass
// es ihn schaetzt (Joyce 2027-01-02: Strecken sollen die 120 voll nutzen koennen).

export interface PortalStand {
  /** So viele Abfragen passen noch in die laufende Stunde. */
  frei: number;
  /** Abfragen, die auf diesem Rechner schon anstehen (geschaetzt). */
  offen: number;
}

/** Portal-Abfragen je wartendem Lauf: Registerblatt 2, Gesellschafterliste 6. */
const JE_LAUF = 2;
const JE_LISTE = 6;

export function portalStandAus(p: { gesamt: number; grenze: number; laeufe: number; listen: number }): PortalStand {
  return { frei: Math.max(0, p.grenze - p.gesamt), offen: p.laeufe * JE_LAUF + p.listen * JE_LISTE };
}

let quelle: () => PortalStand | null = () => null;

/** Beim Start gesetzt; ohne Abfragebuch bleibt es bei null, und das Gateway schaetzt wie frueher. */
export function setzePortalStand(f: () => PortalStand | null): void {
  quelle = f;
}

export function portalStand(): PortalStand | null {
  try {
    return quelle();
  } catch {
    return null;
  }
}

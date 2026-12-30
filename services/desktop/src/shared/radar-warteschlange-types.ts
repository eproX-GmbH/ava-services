// Radar „anklicken, weg, fertig“ (2026-11-12, Wunsch Marc-Antonio): Importieren und
// Ignorieren je Zeile wirken sofort in der Tabelle; die eigentliche Entscheidung
// laeuft gesammelt im Hauptprozess. Diese Typen teilen sich Main, Preload und Renderer.

export interface RadarWarteKandidat {
  discoveryId: string;
  name: string;
  city: string | null;
  plz?: string | null;
  domain?: string | null;
  country?: string;
}

/** Eine Registerfirma, die gemeint sein koennte. */
export interface RadarAuswahlFirma {
  companyId: string;
  name: string;
  ort: string | null;
}

/** Entscheidung des Nutzers: diese Registerfirma, oder keine davon (ueber die Website anlegen). */
export type RadarWahl = { companyId: string; name?: string; ort?: string | null } | "website";

export type RadarWarteStatus = "wartet" | "laeuft" | "fehler";

export interface RadarWarteEintrag extends RadarWarteKandidat {
  entscheidung: "imported" | "dismissed";
  status: RadarWarteStatus;
  /** Zeitpunkt des Klicks (ISO). */
  am: string;
  /** Nur bei status "fehler": warum der Import nicht ging, in Worten. */
  grund?: string;
  /** Nur bei status "fehler": Registerfirmen zur Wahl. */
  auswahl?: RadarAuswahlFirma[];
  wahl?: RadarWahl;
}

export interface RadarWarteErgebnis {
  am: string;
  importiert: number;
  ignoriert: number;
  transactionId: string | null;
  hinweise: string[];
  /** Die ignorierten lassen sich gesammelt zurueckholen (bis zum naechsten Lauf oder Neustart). */
  ruecknehmbar: boolean;
}

export interface RadarWarteStand {
  eintraege: RadarWarteEintrag[];
  /** Sekunden zwischen letztem Klick und Abschicken (Fenster fuer „Rückgängig“). */
  verzoegerungSek: number;
  zuletzt: RadarWarteErgebnis | null;
}

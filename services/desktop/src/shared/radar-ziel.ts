// Die eine Einstellung des Firmen-Radars neben an/aus (Wunsch Patrick und Joyce 2026-12-22):
// Bis wann soll es suchen? Bis N passende Firmen offen sind, oder ohne Ende.
//
// Vorher gab es Intervall, „sofortige Mini-Profil-Verarbeitung“, einen Deckel fuer offene
// Kandidaten und drei Knoepfe fuer einzelne Schritte. Der Deckel zaehlte ALLE offenen Firmen des
// gemeinsamen Bestands (Standard 300) statt der passenden. Bei Joyce standen am 22.12. 3.228 offene
// Firmen gegen den Deckel 300: Der Radar suchte gar nicht mehr. Gezaehlt wird jetzt, was der
// Nutzer meint: Firmen, die zum Idealkundenprofil passen und noch nicht entschieden sind.

/** Ab diesem Score gilt eine Firma als passend. Bewusst fest, keine Einstellung. */
export const RADAR_PASSEND_AB = 70;

/** Auswahl in der Oberflaeche; im Chat geht jede Zahl bis RADAR_ZIEL_MAX. 0 = ohne Ende. */
export const RADAR_ZIELE = [30, 50, 100] as const;
export const RADAR_ZIEL_STANDARD = 50;
export const RADAR_ZIEL_MAX = 1000;
export const RADAR_OHNE_ENDE = 0;

// Suche an Suche, bis das Ziel erreicht ist (Patrick 2026-12-25: „der Radar pausiert sofort“; vorher
// lagen sechs Stunden dazwischen). Zwei feste Bremsen, bewusst keine Einstellung: Jede Suche kostet
// Google-Abfragen, und eine Gegend gibt irgendwann nichts mehr her.
export const RADAR_SUCHEN_AM_TAG = 10;
/** So viele Suchen ohne neue Firma hintereinander, dann ist fuer heute Schluss (bei mehreren Orten eine je Ort). */
export const RADAR_LEER_BIS_SCHLUSS = 2;
/** Nach einem Fehler nicht sofort wieder anrennen. */
export const RADAR_FEHLER_WARTEN_STUNDEN = 1;

/** Was der Radar heute schon getan hat. */
export interface RadarHeute {
  /** Kalendertag auf dem Rechner des Nutzers, JJJJ-MM-TT. */
  tag: string;
  suchen: number;
  /** Suchen hintereinander ohne neue Firma. */
  leer: number;
  /** Kennung des Idealkundenprofils: neues Profil, neue Chance. */
  profil: string;
}

export interface RadarPause {
  grund: "fehler" | "nichts_neues" | "tagesgrenze";
  /** ISO-Zeitpunkt, ab dem von selbst weitergesucht wird. */
  bis: string;
}

/** Was die Oberflaeche von der Radar-Konfiguration sieht. */
export interface RadarEinstellung {
  enabled: boolean;
  ziel: number;
  lastRunAt: string | null;
  lastOutcome: string | null;
  letzteFehlgeschlagen: boolean;
}

/** Einstellung und was der Radar gerade tut (Oberflaeche und Chat). */
export interface RadarStand extends RadarEinstellung {
  laeuft: boolean;
  /** Er bewertet erst Firmen, die schon da sind; gesucht wird danach (PM-2026-0084). */
  bewertet: boolean;
  pause: RadarPause | null;
  /** Warum er gar nicht suchen kann (z. B. kein KI-Modell bereit). */
  hindernis: string | null;
}

export function radarZiel(wert: unknown): number {
  if (typeof wert !== "number" || !Number.isFinite(wert) || wert < 0) return RADAR_ZIEL_STANDARD;
  return Math.min(RADAR_ZIEL_MAX, Math.floor(wert));
}

/**
 * Ziel aus der gespeicherten Datei. Ohne `ziel` ist es ein Stand vor der Vereinfachung: Wer den
 * Deckel bewusst auf 0 (unbegrenzt) gestellt hatte, sucht weiter ohne Ende, alle anderen
 * bekommen den Standard.
 */
export function zielAusDatei(alt: { ziel?: unknown; maxOffeneKandidaten?: unknown }): number {
  if (alt.ziel !== undefined) return radarZiel(alt.ziel);
  return alt.maxOffeneKandidaten === 0 ? RADAR_OHNE_ENDE : RADAR_ZIEL_STANDARD;
}

interface Passung {
  matchScore: number | null;
  bereitsInAva?: boolean;
  /** Das Idealkundenprofil verlangt eine Rechtsform, die der Firma ist aber nicht erkennbar. */
  rechtsformOffen?: boolean;
  /** Eine Uebernahme scheiterte daran, dass sich keine Firma dazu bestimmen liess: der Grund. */
  zuordnungOffen?: string | null;
}

/**
 * Eine Firma zaehlt fuer das Ziel, wenn sie passt, nicht schon in „Meine Firmen“ steht und sich
 * uebernehmen laesst. Ohne den letzten Punkt stand der Radar still: 74 „passende“ Firmen, von denen
 * sich keine einzige uebernehmen liess, hielten ihn von der Suche nach neuen ab (Patrick 2026-12-30).
 */
export function istPassend(r: Passung): boolean {
  return (r.matchScore ?? 0) >= RADAR_PASSEND_AB && r.bereitsInAva !== true && r.rechtsformOffen !== true && !r.zuordnungOffen;
}

/** Passt, liess sich aber keiner Firma zuordnen: wartet auf eine Entscheidung des Nutzers, zaehlt getrennt. */
export function passtOhneZuordnung(r: Passung): boolean {
  return Boolean(r.zuordnungOffen) && istPassend({ ...r, zuordnungOffen: null });
}

/** Passt, steht aber schon in „Meine Firmen“: eigene Zahl neben den neuen (PM-2026-0077), zaehlt nicht fuer das Ziel. */
export function passtUndBekannt(r: Passung): boolean {
  return r.bereitsInAva === true && istPassend({ ...r, bereitsInAva: false });
}

/** Passt sonst, nur die verlangte Rechtsform steht noch nicht fest (B33): zaehlt getrennt. */
export function passtBisAufRechtsform(r: Passung): boolean {
  return r.rechtsformOffen === true && istPassend({ ...r, rechtsformOffen: false });
}

/**
 * Warum eine Firma (noch) keine Punkte hat (B29, 2026-12-25). Vorher stand ueberall dieselbe
 * Sanduhr, auch bei Firmen, deren Website sich nie lesen laesst:
 *   wird_gelesen   = Website kommt noch dran
 *   nicht_lesbar   = Website liess sich nicht auswerten (`ohnePunkteGrund` sagt, warum)
 *   ausserhalb     = liegt in keinem Suchgebiet des Idealkundenprofils, wird nicht bewertet
 *   wird_bewertet  = Website gelesen, Bewertung folgt
 *   andere_rechtsform = das Idealkundenprofil verlangt eine andere (`ohnePunkteGrund` nennt ihre), wird nicht bewertet
 *   rechtsform_ausstehend = nur die Rechtsform zaehlt, und das Impressum wurde noch nicht gelesen
 *   rechtsform_offen  = nur die Rechtsform zaehlt, und sie liess sich nicht feststellen (`ohnePunkteGrund` sagt, warum)
 */
export type OhnePunkte = "wird_gelesen" | "nicht_lesbar" | "ausserhalb" | "wird_bewertet" | "andere_rechtsform" | "rechtsform_ausstehend" | "rechtsform_offen";

export const keineOhnePunkte = (): Record<OhnePunkte, number> => ({ wird_gelesen: 0, nicht_lesbar: 0, ausserhalb: 0, wird_bewertet: 0, andere_rechtsform: 0, rechtsform_ausstehend: 0, rechtsform_offen: 0 });

/**
 * Wie weit ist die Pruefung der Rechtsform (PM-2026-0085)? „nicht_erkennbar“ steht nur da, wenn das
 * Impressum wirklich gelesen wurde; ein Name ohne Zusatz aus Google oder der Karte reicht dafuer nicht.
 */
export type RechtsformStand = "bekannt" | "ausstehend" | "nicht_pruefbar" | "nicht_erkennbar";

export function rechtsformStandText(stand: RechtsformStand, grund: string | null): string {
  if (stand === "bekannt") return "Rechtsform bekannt";
  if (stand === "ausstehend") return "Rechtsformprüfung ausstehend";
  if (stand === "nicht_pruefbar") return `Rechtsform nicht prüfbar: ${grund ? klarerGrund(grund) : "das Impressum ist nicht lesbar"}`;
  return "Rechtsform nicht erkennbar: Im Impressum steht keine eindeutige";
}

/** Eine Firma ohne Punkte: was in der Spalte „Warum passt sie?“ steht. */
export function ohnePunkteText(art: OhnePunkte, grund: string | null): string {
  if (art === "wird_gelesen") return "Die Website wird noch gelesen.";
  if (art === "wird_bewertet") return "Noch nicht bewertet.";
  if (art === "ausserhalb") return "Liegt außerhalb deines Suchgebiets und wird nicht bewertet.";
  if (art === "andere_rechtsform") return `Andere Rechtsform${grund ? ` (${grund})` : ""} als in deinem Idealkundenprofil, wird nicht bewertet.`;
  if (art === "rechtsform_ausstehend") return "Rechtsformprüfung ausstehend: Das Impressum wird noch gelesen.";
  if (art === "rechtsform_offen") return `${grund ?? rechtsformStandText("nicht_erkennbar", null)}. Deshalb gibt es keine Punkte.`;
  return `Nicht bewertbar: ${klarerGrund(grund ?? "Website nicht lesbar")}.`;
}

/** Die gespeicherten Gruende sind fuers Protokoll geschrieben („Website untersagt Crawling (robots.txt)“). */
function klarerGrund(grund: string): string {
  return grund
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/^Website liefert zu wenig Text$/, "auf der Website steht zu wenig Text")
    .replace(/^Website untersagt Crawling$/, "die Website erlaubt kein automatisches Lesen")
    .replace(/^Website nicht (\S+)$/, "die Website ist nicht $1")
    .replace(/^Website /, "die Website ");
}

/** Dieselben Gruende gezaehlt, fuer die Zeile ueber der Tabelle; leer, wenn alle Punkte haben. */
export function ohnePunkteZahlen(o: Record<OhnePunkte, number>): string[] {
  const z = (n: number): string => n.toLocaleString("de-DE");
  const offen = o.wird_gelesen + o.wird_bewertet;
  return [
    ...(offen > 0 ? [`${z(offen)} noch nicht bewertet`] : []),
    ...(o.nicht_lesbar > 0 ? [`${z(o.nicht_lesbar)} nicht bewertbar, weil die Website nicht lesbar ist`] : []),
    ...(o.ausserhalb > 0 ? [`${z(o.ausserhalb)} außerhalb deines Suchgebiets`] : []),
    ...(o.andere_rechtsform > 0 ? [`${z(o.andere_rechtsform)} mit anderer Rechtsform`] : []),
    ...(o.rechtsform_ausstehend > 0 ? [`${z(o.rechtsform_ausstehend)} mit ausstehender Rechtsformprüfung`] : []),
    ...(o.rechtsform_offen > 0 ? [`${z(o.rechtsform_offen)} mit nicht feststellbarer Rechtsform`] : []),
  ];
}

export function radarPausiert(ziel: number, passende: number): boolean {
  return ziel > 0 && passende >= ziel;
}

export function radarTag(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Muss der Radar vor der naechsten Suche warten? null = gleich weiter. */
export function radarPause(
  a: { heute: RadarHeute | null; orte: number; letzteFehlgeschlagen: boolean; lastRunAt: string | null },
  jetzt: Date = new Date(),
): RadarPause | null {
  if (a.letzteFehlgeschlagen && a.lastRunAt) {
    const bis = Date.parse(a.lastRunAt) + RADAR_FEHLER_WARTEN_STUNDEN * 3600_000;
    if (bis > jetzt.getTime()) return { grund: "fehler", bis: new Date(bis).toISOString() };
  }
  if (!a.heute || a.heute.tag !== radarTag(jetzt)) return null;
  const morgen = new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() + 1).toISOString();
  if (a.heute.leer >= Math.max(RADAR_LEER_BIS_SCHLUSS, a.orte)) return { grund: "nichts_neues", bis: morgen };
  if (a.heute.suchen >= RADAR_SUCHEN_AM_TAG) return { grund: "tagesgrenze", bis: morgen };
  return null;
}

export function radarZielText(ziel: number): string {
  return ziel > 0 ? `bis ${ziel} passende Firmen offen sind` : "ohne Ende";
}

/** Ein Satz unter dem Schalter: was der Radar gerade macht und warum. */
export function radarStandText(a: RadarStand & { passende: number }): string {
  if (!a.enabled) return "Der Radar ist aus und sucht keine neuen Firmen.";
  const firmen = a.passende === 1 ? "1 passende Firma wartet" : `${a.passende} passende Firmen warten`;
  const jetzt = a.passende === 1 ? "jetzt 1 passende Firma" : `jetzt ${a.passende} passende Firmen`;
  // Im Chat angestossen, obwohl das Ziel schon erreicht ist: „bis 50 (jetzt 173)“ waere Unsinn.
  if (a.laeuft && a.bewertet) return `Der Radar bewertet gerade Firmen, die schon da sind (${jetzt}). Reicht das nicht, sucht er danach neue.`;
  if (a.laeuft && radarPausiert(a.ziel, a.passende)) return `Der Radar sucht gerade neue Firmen (${jetzt}).`;
  if (a.laeuft) return `Der Radar sucht gerade, ${a.ziel > 0 ? `bis ${a.ziel} passende Firmen offen sind (jetzt ${a.passende})` : `ohne Ende (${jetzt})`}.`;
  if (radarPausiert(a.ziel, a.passende)) {
    return `Ziel erreicht: ${firmen} auf deine Entscheidung. Sind es weniger als ${a.ziel}, sucht der Radar von selbst weiter.`;
  }
  if (a.hindernis) return a.hindernis;
  if (a.pause?.grund === "fehler") {
    const uhr = new Date(a.pause.bis).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    return `Die letzte Suche hat nicht geklappt. Der Radar versucht es gegen ${uhr} Uhr von selbst erneut.`;
  }
  if (a.pause?.grund === "nichts_neues") {
    return `Für heute gibt es in deinem Suchgebiet nichts Neues mehr (${jetzt}). Der Radar sucht morgen weiter. Mehr Firmen bringen weitere Orte, Branchen oder ein größerer Umkreis.`;
  }
  if (a.pause?.grund === "tagesgrenze") return `Der Radar hat heute ${RADAR_SUCHEN_AM_TAG} Mal gesucht (${jetzt}) und macht morgen weiter.`;
  return `Der Radar sucht, ${a.ziel > 0 ? `bis ${a.ziel} passende Firmen offen sind (jetzt ${a.passende})` : `ohne Ende (${jetzt})`}. Die nächste Suche startet gleich.`;
}

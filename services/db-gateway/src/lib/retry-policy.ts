// Auto-Retry-Politik fuer EntityProgress (geteilt von persist-bus und event-bus).

/** Operator 2026-09-09: Nur voruebergehende Fehler (Zeitueberschreitung,
 *  Quelle nicht erreichbar, Rate-Limit, 5xx) werden automatisch
 *  wiederholt. Dauerhafte Fehler ("Kein Registereintrag gefunden",
 *  "Element nicht gefunden") bekommen sofort giveUpAt — der Nutzer kann
 *  manuell "Schritt erneut starten". Vorher lief z. B. ein Handelsregister-
 *  Scrape ohne Treffer fuenfmal je ~5 Minuten neu. SQL-Regex (case-
 *  insensitive), genutzt von persist-bus.ts und event-bus.ts.
 *
 *  PM-2026-0123 (2027-01-01): Wer im Fehlertext einen neuen Versuch ankuendigt, bekommt ihn.
 *  "AVA versucht es spaeter erneut" stand seit B34 am Registerfehler, passte aber auf kein
 *  Wort dieser Liste; die Firma war damit sofort aufgegeben. Dazu die Aussetzer des
 *  Registerportals, die im Klartext nichts davon sagen. scripts/test-wiederholung.mjs haelt
 *  die Texte der Dienste gegen diese Liste. */
export const RETRYABLE_ERROR_SQL_RE = "(zeitüberschreitung|zeitueberschreitung|nicht erreichbar|timeout|timed out|econnreset|etimedout|econnrefused|rate limit|\\m429\\M|\\m50[234]\\M|reagiert nicht|wird nachgeholt|versucht es später erneut|derzeit nicht abrufbar|could not obtain si xml|could not locate \"erweiterte suche\"|terminated early|session not created)";

/** Abstand bis zum naechsten Versuch in Sekunden, je Fehlversuch (der letzte Wert gilt weiter). */
const ABSTAND_LANGSAM = [300, 1800, 7200, 28800, 86400];
const ABSTAND_SCHNELL = [60, 300, 900, 3600, 14400];
/** Ende der Wiederholungen: so viele Fehlversuche UND aelter als ein Tag. */
export const VERSUCHE_MAX = 5;

/** SQL: naechster Versuch nach dem `versuch`-ten Fehlschlag (SQL-Ausdruck), langsam fuer Quellen mit Abruflimit. */
export const naechsterVersuchSql = (dienst: string, versuch: string): string =>
  `NOW() + (CASE WHEN ${dienst} IN ('structured-content', 'company-publication', 'website')
              THEN (ARRAY[${ABSTAND_LANGSAM.join(", ")}])[LEAST(${versuch}, ${ABSTAND_LANGSAM.length})]
              ELSE (ARRAY[${ABSTAND_SCHNELL.join(", ")}])[LEAST(${versuch}, ${ABSTAND_SCHNELL.length})] END) * INTERVAL '1 second'`;

/** Der Ankuendigungssatz der Dienste und was nach dem letzten Versuch stattdessen dasteht. */
export const ANKUENDIGUNG = "AVA versucht es später erneut.";
export const AUFGEGEBEN = "AVA hat es mehrfach versucht und hört jetzt damit auf. Du kannst den Schritt neu starten.";

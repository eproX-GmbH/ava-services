// Weitere Dienste (docs/PLAN_CLOSE_MCP.md C2, docs/PLAN_LOESUNGSKARTEN.md L6):
// Zugangsarten, vorbereitete Dienste und die Zugangsanfrage, die AVA im Chat
// stellt. Geteilt zwischen Einstellungen, Chat-Karte und Hauptprozess.

/**
 * keine        ohne Zugang
 * zugangscode  ein Schluessel/Token, gesendet als "Authorization: Bearer …"
 * kopfzeilen   frei benannte Kopfzeilen (z. B. Close-API-Key)
 * anmeldung    Benutzername und Passwort (HTTP Basic)
 * client       OAuth 2.0 Client Credentials: Client-ID, Client-Secret, Token-Adresse, Scopes
 */
export type DienstZugangArt = "keine" | "zugangscode" | "kopfzeilen" | "anmeldung" | "client";
export const DIENST_ZUGANG_ARTEN: readonly DienstZugangArt[] = ["keine", "zugangscode", "kopfzeilen", "anmeldung", "client"];

// ---- Dienste ohne eigene Werkzeugschnittstelle (docs/PLAN_KONTAKTSTRECKE.md, KS7) ----
//
// Manche Dienste bieten nur eine REST-Schnittstelle. Fuer sie beschreibt eine
// Vorlage die Aufrufe als Werkzeuge: reine Daten, kein Code je Dienst. Der Nutzer
// verbindet nur seinen Zugang; Adressen und Aufrufe kommen ausschliesslich von
// hier. Das ist ausdruecklich kein freier HTTP-Schritt.

/** Was ein Aufruf bewirkt. `versand` = geht nach aussen, kann Geld kosten, laesst sich nicht zurueckholen. */
export type RestWirkung = "lesen" | "anlegen" | "aendern" | "loeschen" | "versand";
export const REST_WIRKUNGEN: readonly RestWirkung[] = ["lesen", "anlegen", "aendern", "loeschen", "versand"];

/** Art eines Werkzeugs, ueber die Workflow-Vorlagen Dienste ansprechen (main/workflows/rollen.ts). */
export type WerkzeugRollenArt = "brief_versenden" | "kontakt_anlegen" | "notiz_ablegen" | "aufgabe_anlegen";
export const WERKZEUG_ROLLEN_ARTEN: readonly WerkzeugRollenArt[] = ["brief_versenden", "kontakt_anlegen", "notiz_ablegen", "aufgabe_anlegen"];

/** Ein Parameter eines Aufrufs, als JSON-Schema-Eigenschaft (so sieht ihn das Modell). */
export interface RestParameter {
  type: "string" | "number" | "integer" | "boolean";
  description: string;
  enum?: string[];
  maxLength?: number;
}

/**
 * Wohin ein Parameter in der Anfrage geht. `feld` ist der Name beim Dienst
 * (Standard: Name des Parameters).
 *   pfad      ersetzt den Platzhalter {feld} im Pfad
 *   query     Abfrage-Parameter in der Adresse
 *   rumpf     Feld im JSON-Rumpf; ein Punkt trennt Ebenen ("recipient.zip")
 *   formular  Textfeld eines Datei-Uploads (multipart)
 *   datei     Parameter vom Typ „datei“: eine PDF-Datei aus einem lokalen Pfad oder
 *             der Dokumenten-Ablage, als Datei-Teil eines Uploads (multipart)
 */
export type RestZiel =
  | { nach: "pfad"; feld?: string }
  | { nach: "query"; feld?: string }
  | { nach: "rumpf"; feld?: string }
  | { nach: "formular"; feld?: string }
  | { nach: "datei"; feld?: string };

/** Der Teil eines Aufrufs, den der Anbieter vorgibt: Methode, Pfad, Felder, Antwort. */
export interface RestAnfrage {
  methode: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Pfad unterhalb der Basisadresse; Platzhalter in geschweiften Klammern ("/letters/{kennung}"). */
  pfad: string;
  /** Parameter → Stelle in der Anfrage. Parameter ohne Eintrag werden nicht gesendet. */
  abbildung: Record<string, RestZiel>;
  /** Feste Werte, die der Dienst bei diesem Aufruf braucht. */
  fest?: { query?: Record<string, string>; rumpf?: Record<string, string | number | boolean>; formular?: Record<string, string> };
  /**
   * Feld des Ergebnisses → Stelle in der Antwort (ein Punkt trennt Ebenen), z. B.
   * { kennung: "id", status: "status" }. Fehlt die Angabe, liefert das Werkzeug die
   * einfachen Felder der obersten Ebene der Antwort.
   */
  ergebnis?: Record<string, string>;
}

/** Zusatzangaben fuer Aufrufe der Wirkungsklasse `versand`. */
export interface RestVersand {
  /** Kanal fuer den Vorgangsschutz ("brief"). */
  kanal: string;
  /** Was verschickt wird, als Hauptwort ohne Artikel, fuer die Rueckfrage ("Brief"). */
  gegenstand: string;
  /**
   * Parameter, die den Empfaenger nennen, fuer die Rueckfrage: je Eintrag eine
   * Gruppe, die zusammen angezeigt wird ([["vorname", "nachname"], ["plz", "ort"]]).
   */
  empfaenger: string[][];
  /** Feld des Ergebnisses mit der Kennung des Vorgangs beim Dienst (wird als Beleg festgehalten). */
  beleg?: string;
}

/** Ein Aufruf als Werkzeug `mcp_<dienst>_<name>`. */
export interface RestAufruf {
  /** Kurzname: Kleinbuchstaben, Ziffern, Unterstrich. */
  name: string;
  /** Anzeigename ("Brief versenden"). */
  titel: string;
  /** Deutsche Kurzbeschreibung fuer AVA und die Werkzeugsuche. */
  beschreibung: string;
  wirkung: RestWirkung;
  /** Rolle, die der Aufruf in Workflow-Vorlagen erfuellt. */
  rolle?: WerkzeugRollenArt;
  /** JSON-Schema der Parameter, wie es die Werkzeuge erwarten. */
  parameter: { type: "object"; properties: Record<string, RestParameter>; required?: string[] };
  /** Pflicht bei wirkung `versand`. */
  versand?: RestVersand;
  /**
   * Angaben des Anbieters. `null` = noch nicht freigeschaltet: Der Aufruf ist
   * vorbereitet, wird aber nicht als Werkzeug angemeldet und ist nicht aufrufbar.
   */
  anfrage: RestAnfrage | null;
  /** Warum der Aufruf nicht freigeschaltet ist (Anzeige). */
  gesperrtWeil?: string;
}

/** Harmloser Lesezugriff, mit dem AVA den Zugang prueft. */
export interface RestTest {
  methode: "GET";
  pfad: string;
}

/** REST-Beschreibung eines Dienstes. Die Basisadresse ist `DienstVorlage.url`. */
export interface RestBeschreibung {
  /** `null` = der Anbieter nennt keinen Aufruf zum Pruefen; der Zugang faellt erst beim ersten Einsatz auf. */
  test: RestTest | null;
  aufrufe: RestAufruf[];
  /** Zeitlimit je Aufruf in Millisekunden (Standard 30 s). */
  zeitlimitMs?: number;
  /** Groesste Antwort in Bytes (Standard 1 MB). */
  maxAntwortBytes?: number;
}

export const REST_NICHT_FREIGESCHALTET = "Angaben des Anbieters fehlen";

export interface DienstVorlage {
  id: string;
  name: string;
  /** Adresse des Dienstes; bei REST-Vorlagen die Basisadresse, unter der alle Aufrufe liegen. */
  url: string;
  /**
   * mcp = Werkzeugdienst, a2a = Agent. REST-Vorlagen tragen hier ebenfalls "mcp"
   * (fuer die Eingabemaske ein Werkzeugdienst) und zusaetzlich `rest`; massgeblich
   * fuer die Anbindung ist `rest`.
   */
  art: "mcp" | "a2a";
  zugang: DienstZugangArt;
  kopfzeilen?: Array<{ name: string; hinweis: string; wert?: string }>;
  /** Wo der Nutzer den Zugang im Dienst findet (Anzeige). */
  hinweis: string;
  tokenAdresse?: string;
  scope?: string;
  /**
   * Nur bei Diensten ohne eigene Werkzeugschnittstelle: die Aufrufe als Werkzeuge.
   * Zugang dann nur zugangscode (Bearer), kopfzeilen oder anmeldung (Basic).
   */
  rest?: RestBeschreibung;
}

// ---- Versendio (Briefversand) ----------------------------------------------------
//
// Oeffentlich belegt (Website des Anbieters, Stand 2026-12-12): Basisadresse,
// Schluessel als Bearer und `POST /contacts` mit den unten abgebildeten Feldern
// (Antwort 201). Alles Weitere steht nur in der Dokumentation in der Versendio-App.
//
// EINZIGE STELLE ZUM NACHTRAGEN: Sobald die Angaben des Anbieters vorliegen, hier
// Methode, Pfad, Felder und Antwort eintragen. Solange ein Eintrag `null` ist, ist
// der Aufruf nicht freigeschaltet (kein Werkzeug, nicht aufrufbar). Nichts raten.
//
// Form eines Eintrags (Platzhalter, KEINE Angabe des Anbieters):
//   briefVersenden: {
//     methode: "POST",
//     pfad: "/<Pfad laut Anbieter>",
//     abbildung: {
//       datei: { nach: "datei", feld: "<Feldname der PDF-Datei>" },
//       nachname: { nach: "formular", feld: "<Feldname>" },   // bei JSON-Rumpf: nach: "rumpf"
//       …
//     },
//     ergebnis: { kennung: "<Feld mit der Kennung des Briefs>", status: "<Feld mit dem Stand>" },
//   },
//   statusAbfragen: { methode: "GET", pfad: "/<Pfad laut Anbieter>/{kennung}", abbildung: { kennung: { nach: "pfad" } }, ergebnis: { status: "<Feld>" } },
//   verbindungstest: { methode: "GET", pfad: "/<harmloser Lesezugriff laut Anbieter>" },
// Weichen die Felder des Anbieters von den vorbereiteten Parametern ab (etwa Kennung
// eines Kontakts statt Anschrift), die Parameter des Aufrufs weiter unten mit anpassen.
const VERSENDIO_ANBIETERANGABEN: {
  verbindungstest: RestTest | null;
  briefVersenden: RestAnfrage | null;
  statusAbfragen: RestAnfrage | null;
} = {
  verbindungstest: null,
  briefVersenden: null,
  statusAbfragen: null,
};

const VERSENDIO_ANSCHRIFT: Record<string, RestParameter> = {
  anrede: { type: "string", description: "Anrede des Empfängers, z. B. Herr oder Frau", maxLength: 40 },
  vorname: { type: "string", description: "Vorname des Empfängers", maxLength: 120 },
  nachname: { type: "string", description: "Nachname des Empfängers", maxLength: 120 },
  firma: { type: "string", description: "Firma des Empfängers", maxLength: 200 },
  strasse: { type: "string", description: "Straße und Hausnummer", maxLength: 200 },
  plz: { type: "string", description: "Postleitzahl", maxLength: 20 },
  ort: { type: "string", description: "Ort", maxLength: 120 },
  land: { type: "string", description: "Land in der Schreibweise, die Versendio erwartet (nicht belegt; im Zweifel weglassen)", maxLength: 80 },
};

const VERSENDIO: DienstVorlage = {
  id: "versendio",
  art: "mcp",
  name: "Versendio",
  url: "https://app.versendio.de/api/v1",
  zugang: "zugangscode",
  hinweis:
    "Briefversand über dein Versendio-Konto: Druck, Kuvertierung und Zustellung. Den Schlüssel (beginnt mit vk_live_) erzeugst du in Versendio unter Einstellungen → Integrationen und trägst ihn hier ein. " +
    "Im Moment kann AVA dort Kontakte anlegen. Briefe verschicken und den Stand abfragen folgt, sobald die Angaben des Anbieters vorliegen.",
  rest: {
    test: VERSENDIO_ANBIETERANGABEN.verbindungstest,
    aufrufe: [
      {
        name: "kontakt_anlegen",
        titel: "Kontakt anlegen",
        beschreibung:
          "Legt in Versendio einen Kontakt mit Postanschrift an (Empfänger für Briefe). Braucht Straße, Postleitzahl und Ort sowie Nachname oder Firma. Das ist kein Briefversand.",
        wirkung: "anlegen",
        parameter: { type: "object", properties: VERSENDIO_ANSCHRIFT, required: ["strasse", "plz", "ort"] },
        anfrage: {
          methode: "POST",
          pfad: "/contacts",
          abbildung: {
            anrede: { nach: "rumpf", feld: "salutation" },
            vorname: { nach: "rumpf", feld: "firstName" },
            nachname: { nach: "rumpf", feld: "lastName" },
            firma: { nach: "rumpf", feld: "company" },
            strasse: { nach: "rumpf", feld: "street" },
            plz: { nach: "rumpf", feld: "zip" },
            ort: { nach: "rumpf", feld: "city" },
            land: { nach: "rumpf", feld: "country" },
          },
          // Die Felder der Antwort sind nicht belegt: ohne `ergebnis` liefert das
          // Werkzeug die einfachen Felder der Antwort, wie der Dienst sie nennt.
        },
      },
      {
        name: "brief_versenden",
        titel: "Brief versenden",
        beschreibung:
          "Übergibt einen fertigen Brief als PDF an Versendio zum Drucken, Kuvertieren und Zustellen. Kostet Geld und lässt sich nicht zurückholen; AVA fragt vor jedem Versand einzeln nach.",
        wirkung: "versand",
        rolle: "brief_versenden",
        parameter: {
          type: "object",
          properties: {
            datei: { type: "string", description: "Der freigegebene Brief als PDF: Pfad der Datei auf diesem Rechner oder ihre Kennung in der Dokumenten-Ablage", maxLength: 1000 },
            ...VERSENDIO_ANSCHRIFT,
          },
          required: ["datei", "strasse", "plz", "ort"],
        },
        versand: { kanal: "brief", gegenstand: "Brief", empfaenger: [["anrede", "vorname", "nachname"], ["firma"], ["strasse"], ["plz", "ort"], ["land"]], beleg: "kennung" },
        anfrage: VERSENDIO_ANBIETERANGABEN.briefVersenden,
        gesperrtWeil: REST_NICHT_FREIGESCHALTET,
      },
      {
        name: "status_abfragen",
        titel: "Status abfragen",
        beschreibung: "Fragt bei Versendio den Stand eines übergebenen Briefs ab (Kennung aus dem Versand).",
        wirkung: "lesen",
        parameter: { type: "object", properties: { kennung: { type: "string", description: "Kennung des Briefs bei Versendio (aus dem Ergebnis von Brief versenden)", maxLength: 200 } }, required: ["kennung"] },
        anfrage: VERSENDIO_ANBIETERANGABEN.statusAbfragen,
        gesperrtWeil: REST_NICHT_FREIGESCHALTET,
      },
    ],
  },
};

export const DIENST_VORLAGEN: DienstVorlage[] = [
  {
    id: "close",
    art: "mcp",
    name: "Close",
    url: "https://mcp.close.com/mcp",
    zugang: "kopfzeilen",
    kopfzeilen: [
      { name: "Close-API-Key", hinweis: "Schlüssel aus Close (Einstellungen → Entwickler)" },
      { name: "Close-Scope", hinweis: "Zugriffsbereich laut Close; vorbelegt ist sicheres Schreiben", wert: ["mcp", "write_safe"].join(".") },
    ],
    hinweis: "Kontakte, Aktivitäten, Chancen und Aufgaben in Close. Vorbelegt ist Lesen und sicheres Schreiben; Löschen erlaubt erst der Zugriffsbereich für destruktives Schreiben (siehe Close-Dokumentation).",
  },
  {
    id: "compleadly",
    art: "mcp",
    name: "CompLeadly",
    url: "https://mcp.complead.ly/user/mcp",
    zugang: "zugangscode",
    hinweis: "LinkedIn-Sequenzen über dein CompLeadly-Konto. Zugangscode in CompLeadly unter Einstellungen → Eigene KI verbinden anlegen („Neuer Token“) und hier eintragen.",
  },
  VERSENDIO,
];

export function vorlageFuer(name: string | undefined | null): DienstVorlage | null {
  if (!name) return null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return DIENST_VORLAGEN.find((v) => v.id === slug || v.name.toLowerCase().replace(/[^a-z0-9]+/g, "") === slug) ?? null;
}

/** Adresse in einheitlicher Schreibweise (ohne Schraegstrich am Ende), "" bei ungueltiger Adresse. */
export function adresseEinheitlich(adresse: string | undefined | null): string {
  try {
    const u = new URL((adresse ?? "").trim());
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return "";
  }
}

/** REST-Vorlage, deren Basisadresse genau diese Adresse ist. */
export function restVorlageFuerAdresse(adresse: string | undefined | null, vorlagen: readonly DienstVorlage[] = DIENST_VORLAGEN): DienstVorlage | null {
  const a = adresseEinheitlich(adresse);
  if (!a) return null;
  return vorlagen.find((v) => v.rest && adresseEinheitlich(v.url) === a) ?? null;
}

/** Vorbereitete, aber noch nicht freigeschaltete Aufrufe einer Vorlage (Anzeige als Hinweis). */
export function nichtFreigeschaltet(v: DienstVorlage | null | undefined): Array<{ titel: string; grund: string }> {
  return (v?.rest?.aufrufe ?? []).filter((a) => a.anfrage === null).map((a) => ({ titel: a.titel, grund: a.gesperrtWeil ?? REST_NICHT_FREIGESCHALTET }));
}

/** Was AVA im Chat erfragt; enthaelt nie Zugangsdaten, nur Vorbelegung. */
export interface ZugangAnfrage {
  vorlage?: string;
  name?: string;
  url?: string;
  art?: "mcp" | "a2a";
  zugang?: DienstZugangArt;
  /** Ein Satz, wofuer AVA den Zugang braucht. */
  grund?: string;
}

/** Was die Karte an AVA zurueckmeldet; ebenfalls ohne Zugangsdaten. */
export interface ZugangErgebnis {
  verbunden: boolean;
  abgebrochen?: boolean;
  name?: string;
  slug?: string;
  werkzeuge?: number;
  fehler?: string;
}

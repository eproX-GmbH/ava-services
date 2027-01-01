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
  /** Kurzer Name fuer die Rueckfrage vor dem Aufruf ("Brief in Versendio"); ohne = Name des Parameters. */
  titel?: string;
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
  /**
   * Nur Versand: Feld im JSON-Rumpf, an dem der Dienst eine Wiederholung erkennt. AVA sendet dort eine
   * aus dem Vorgangsschluessel abgeleitete UUID, damit auch der Dienst denselben Versand nur einmal bucht.
   */
  wiederholungsschutz?: string;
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
  /** Ein Satz fuer die Rueckfrage, wenn mehr zu wissen ist als Empfaenger und Datei. */
  hinweis?: string;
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
   * Nur REST-Vorlagen: weitere Basisadressen mit derselben Schnittstelle, zum Testen ohne echten
   * Versand. Fest im Code wie `url`; andere Adressen werden nie zu einem REST-Dienst.
   */
  testadressen?: string[];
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
  /** Ereignisse, die der Dienst ueber den Rueckkanal melden soll, wenn der Nutzer nichts anderes nennt. */
  rueckkanalEreignisse?: string[];
  /**
   * Nur bei Diensten ohne eigene Werkzeugschnittstelle: die Aufrufe als Werkzeuge.
   * Zugang dann nur zugangscode (Bearer), kopfzeilen oder anmeldung (Basic).
   */
  rest?: RestBeschreibung;
}

// ---- Versendio (Briefversand) ----------------------------------------------------
//
// Belegt durch den veroeffentlichten Quelltext der Schnittstelle
// (https://github.com/novax-digital/versendio, Stand 2026-12-29): Schluessel als Bearer,
// `POST /contacts` und `POST /letters/send`. Verschickt wird immer ein Brief, der in
// Versendio angelegt und versandbereit ist (letterId), mit Platzhaltern fuer den
// Empfaenger. Ein PDF nimmt die Schnittstelle nicht an, und sie nennt weder die
// angelegten Briefe noch den Stand eines Versands; dafuer gibt es hier deshalb keinen Aufruf.

const VERSENDIO_ANSCHRIFT: Record<string, RestParameter> = {
  anrede: { type: "string", description: "Anrede des Empfängers, z. B. Herr oder Frau", maxLength: 40 },
  vorname: { type: "string", description: "Vorname des Empfängers", maxLength: 80 },
  nachname: { type: "string", description: "Nachname des Empfängers", maxLength: 80 },
  firma: { type: "string", description: "Firma des Empfängers", maxLength: 160 },
  strasse: { type: "string", description: "Straße und Hausnummer", maxLength: 200 },
  plz: { type: "string", description: "Postleitzahl", maxLength: 10 },
  ort: { type: "string", description: "Ort", maxLength: 120 },
  land: { type: "string", description: "Land als zweistelliger Code, z. B. DE (Standard)", maxLength: 2 },
};

/** Anschrift im JSON-Rumpf; `unter` = Objekt, in dem sie steht ("recipient."). */
const versendioAnschrift = (unter = ""): Record<string, RestZiel> => ({
  anrede: { nach: "rumpf", feld: `${unter}salutation` },
  vorname: { nach: "rumpf", feld: `${unter}firstName` },
  nachname: { nach: "rumpf", feld: `${unter}lastName` },
  firma: { nach: "rumpf", feld: `${unter}company` },
  strasse: { nach: "rumpf", feld: `${unter}street` },
  plz: { nach: "rumpf", feld: `${unter}zip` },
  ort: { nach: "rumpf", feld: `${unter}city` },
  land: { nach: "rumpf", feld: `${unter}country` },
});

const VERSENDIO: DienstVorlage = {
  id: "versendio",
  art: "mcp",
  name: "Versendio",
  url: "https://app.versendio.de/api/v1",
  // Eigener Nachbau der beiden Aufrufe zum Testen von Kontaktstrecken: druckt und verschickt nichts.
  testadressen: ["https://ava-dienste-simulator.vercel.app/api/v1"],
  zugang: "zugangscode",
  hinweis:
    "Briefversand über dein Versendio-Konto: Druck, Kuvertierung und Zustellung. Den Schlüssel (beginnt mit vk_live_) erzeugst du in Versendio unter Einstellungen → Integrationen und trägst ihn hier ein. " +
    "Den Brief legst du einmal in Versendio an, mit Platzhaltern für den Empfänger; AVA verschickt ihn nach deiner Freigabe an einzelne Empfänger. Ein eigenes PDF nimmt Versendio darüber nicht an.",
  rest: {
    test: null,
    aufrufe: [
      {
        name: "kontakt_anlegen",
        titel: "Kontakt anlegen",
        beschreibung:
          "Legt in Versendio einen Kontakt mit Postanschrift an (Empfänger für Briefe). Braucht Straße, Postleitzahl und Ort sowie Nachname oder Firma. Das ist kein Briefversand.",
        wirkung: "anlegen",
        parameter: { type: "object", properties: VERSENDIO_ANSCHRIFT, required: ["strasse", "plz", "ort"] },
        anfrage: { methode: "POST", pfad: "/contacts", abbildung: versendioAnschrift(), ergebnis: { kennung: "contact.id" } },
      },
      {
        name: "brief_versenden",
        titel: "Brief versenden",
        beschreibung:
          "Verschickt einen in Versendio angelegten, versandbereiten Brief an einen Empfänger: Versendio setzt die Anschrift ein, druckt, kuvertiert und stellt zu. Braucht die Kennung des Briefs aus Versendio (UUID); ein PDF oder einen Text aus AVA nimmt Versendio nicht an. " +
          "Kostet Geld und lässt sich nicht zurückholen; AVA fragt vor jedem Versand einzeln nach.",
        wirkung: "versand",
        rolle: "brief_versenden",
        parameter: {
          type: "object",
          properties: {
            briefId: { type: "string", titel: "Brief in Versendio", description: "Kennung des in Versendio angelegten Briefs (UUID, steht dort in der Adresszeile des Briefs). Vom Nutzer erfragen, nie raten.", maxLength: 60 },
            ...VERSENDIO_ANSCHRIFT,
            farbe: { type: "boolean", titel: "Farbdruck", description: "Farbig drucken (Standard: schwarz-weiß)" },
            beidseitig: { type: "boolean", titel: "beidseitig", description: "Beidseitig drucken (Standard: einseitig)" },
            einschreiben: { type: "string", titel: "Einschreiben", description: "none = normaler Brief (Standard), einwurf = Einwurf-Einschreiben, einschreiben = Einschreiben, rueckschein = Einschreiben mit Rückschein", enum: ["none", "einwurf", "einschreiben", "rueckschein"] },
          },
          required: ["briefId", "strasse", "plz", "ort"],
        },
        versand: {
          kanal: "brief",
          gegenstand: "Brief",
          empfaenger: [["anrede", "vorname", "nachname"], ["firma"], ["strasse"], ["plz", "ort"], ["land"]],
          hinweis: "Es geht der Brief raus, der in Versendio unter dieser Kennung angelegt ist. Ein in AVA vorbereiteter Text wird nicht mitgeschickt.",
          beleg: "kennung",
        },
        anfrage: {
          methode: "POST",
          pfad: "/letters/send",
          abbildung: {
            briefId: { nach: "rumpf", feld: "letterId" },
            ...versendioAnschrift("recipient."),
            farbe: { nach: "rumpf", feld: "options.color" },
            beidseitig: { nach: "rumpf", feld: "options.duplex" },
            einschreiben: { nach: "rumpf", feld: "options.registered" },
          },
          ergebnis: { kennung: "jobId", status: "status", preisCent: "priceCents" },
          wiederholungsschutz: "idempotencyKey",
        },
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
    rueckkanalEreignisse: ["connection_request_sent", "connection_request_accepted", "message_sent", "lead_replied"],
  },
  VERSENDIO,
];

export function vorlageFuer(name: string | undefined | null): DienstVorlage | null {
  if (!name) return null;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return DIENST_VORLAGEN.find((v) => v.id === slug || v.name.toLowerCase().replace(/[^a-z0-9]+/g, "") === slug) ?? null;
}

/** Heissen zwei Dienste fuer den Nutzer gleich? Gross/klein, Leer- und Satzzeichen zaehlen nicht. */
export function gleicherDienstName(a: string, b: string): boolean {
  return namensKern(a) === namensKern(b);
}

const namensKern = (x: string): string => x.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Welche verbundenen Dienste meint eine Angabe („CompLeadly“, „compleadly“, Kennung)? Gibt es keinen
 * genau so benannten, zaehlen die nummerierten: „compleadly“ meint „compleadly2“, wenn der erste
 * Eintrag laengst entfernt ist. Eine Angabe mit Nummer („CompLeadly 2“) wird nie gelockert.
 */
export function gemeinteDienste<T extends { id: string; name: string; slug: string }>(liste: readonly T[], angabe: string): T[] {
  const e = angabe.trim();
  const kern = namensKern(e);
  const genau = liste.filter((d) => d.id === e || d.slug === e.toLowerCase() || namensKern(d.name) === kern);
  if (genau.length > 0 || !kern || /\d$/.test(kern)) return genau;
  const ohneNummer = (x: string): string => x.replace(/\d+$/, "");
  return liste.filter((d) => ohneNummer(namensKern(d.name)) === kern || ohneNummer(d.slug) === kern);
}

/** Gilt ein Ereignis des Dienstes `slug` als eines von `angabe` (z. B. Filter eines Workflows)? Ein genau passender Kurzname geht vor. */
export function istDienstGemeint(liste: ReadonlyArray<{ id: string; name: string; slug: string }>, angabe: string, slug: string): boolean {
  const a = angabe.trim().toLowerCase();
  if (a === slug) return true;
  if (liste.some((d) => d.slug === a)) return false;
  return gemeinteDienste(liste, angabe).some((d) => d.slug === slug);
}

/** Naechster freier Name neben gleichnamigen Diensten: „CompLeadly“ → „CompLeadly 2“. */
export function freierDienstName(name: string, vergeben: readonly string[]): string {
  const basis = name.trim().slice(0, 56);
  let kandidat = basis;
  for (let n = 2; vergeben.some((v) => gleicherDienstName(v, kandidat)); n++) kandidat = `${basis} ${n}`;
  return kandidat;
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

/** Alle Basisadressen, unter denen AVA die Aufrufe dieser Vorlage ausfuehrt. */
export function vorlagenAdressen(v: DienstVorlage): string[] {
  return [v.url, ...(v.testadressen ?? [])];
}

/** REST-Vorlage, zu deren Basisadressen genau diese Adresse gehoert. */
export function restVorlageFuerAdresse(adresse: string | undefined | null, vorlagen: readonly DienstVorlage[] = DIENST_VORLAGEN): DienstVorlage | null {
  const a = adresseEinheitlich(adresse);
  if (!a) return null;
  return vorlagen.find((v) => v.rest && vorlagenAdressen(v).some((x) => adresseEinheitlich(x) === a)) ?? null;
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
  /** true = der neue Zugang ist an die Stelle eines bestehenden Dienstes getreten. */
  ersetzt?: boolean;
  fehler?: string;
}

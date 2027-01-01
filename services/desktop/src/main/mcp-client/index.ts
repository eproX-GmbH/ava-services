// Verwaltung der verbundenen Dienste (docs/PLAN_CLOSE_MCP.md, C2): laedt die
// Dienste beim Start, verbindet sie im Hintergrund, registriert ihre Werkzeuge
// in der Werkzeugliste des Agenten (und damit in tool_search und in den
// Workflows) und entfernt sie beim Trennen. Organisationsschalter
// `mcp.dienste`: aus = keine Werkzeuge, keine Verbindung.
//
// docs/PLAN_KONTAKTSTRECKE.md, KS7: dritte Art „rest“ fuer Dienste ohne eigene
// Werkzeugschnittstelle. Ihre Aufrufe kommen aus einer Vorlage im Code
// (shared/dienst-vorlagen.ts); der Nutzer hinterlegt nur den Zugang. Ob ein Dienst
// so angebunden wird, entscheidet allein die Basisadresse der Vorlage.

import { EventEmitter } from "node:events";
import type { ToolRegistry } from "../agent/tool-registry";
import { versandWerkzeugMelden, versandWerkzeugVergessen } from "../agent/versand";
import { featureEnabled, onOrgPolicyChange } from "../org-policy";
import { setzeWerkzeugArt } from "../workflows/catalog";
import { rolleMelden, rolleVergessen } from "../workflows/rollen";
import { DIENST_VORLAGEN, adresseEinheitlich, freierDienstName, gleicherDienstName, nichtFreigeschaltet, restVorlageFuerAdresse, vorlagenAdressen, type DienstVorlage } from "../../shared/dienst-vorlagen";
import { McpVerbindung, fehlerText, zugangsKopfzeilen, type McpAufrufErgebnis, type McpWerkzeugBeschreibung } from "./client";
import { agentenkarteLaden, auftragSenden, auftragStatus } from "./a2a";
import { REST_MAX_ANTWORT_BYTES, REST_ZEITLIMIT_MS, RestFehler, baueTestAnfrage, basisadresse, geheimnisWerte, ohneGeheimnisse, pruefeRestVorlage, restZugangsKopfzeilen, sende, type DateiQuelle } from "./rest";
import { baueRestWerkzeuge } from "./rest-werkzeuge";
import { verbergeAdresse } from "./rueckkanal";
import { entferneDienst, ladeDienste, neueId, slugAus, speichereDienst, type DienstArt, type McpDienst, type McpGeheimnisse, type McpZugangArt } from "./store";
import type { VorgangGateway } from "./vorgang";
import { baueAgentWerkzeuge, baueWerkzeuge, type WerkzeugBau } from "./werkzeuge";

export interface McpDienstAnzeige extends Omit<McpDienst, "art"> {
  /**
   * mcp = Werkzeugdienst, a2a = Agent. Dienste aus einer REST-Vorlage erscheinen
   * hier als Werkzeugdienst ("mcp"): gleiche Werkzeuge, gleiche Kategorie. Wie der
   * Dienst wirklich angebunden ist, steht in `anbindung`.
   */
  art: "mcp" | "a2a";
  anbindung: DienstArt;
  verbunden: boolean;
  transport: "http" | "sse" | "a2a" | "rest" | null;
  werkzeugNamen: string[];
  /** Nur REST: Zugang gespeichert, aber noch nie durch einen Aufruf bestaetigt. */
  ungeprueft?: boolean;
  /** Nur REST: vorbereitete Funktionen, die noch nicht freigeschaltet sind. */
  offeneFunktionen?: Array<{ titel: string; grund: string }>;
}

interface Laufend {
  dienst: McpDienst;
  geheimnisse: McpGeheimnisse;
  verbindung: McpVerbindung | null;
  /** A2A: geladene Agentenkarte gilt als "verbunden". */
  agentVerbunden: boolean;
  /** REST: Werkzeuge aus der Vorlage sind angemeldet. */
  restVerbunden?: boolean;
  werkzeugNamen: string[];
  /** Nur Werkzeugdienste: was der Dienst anbietet, wie er es beschreibt. */
  funktionen?: McpWerkzeugBeschreibung[];
}

function artVon(d: McpDienst): DienstArt {
  return d.art === "a2a" ? "a2a" : d.art === "rest" ? "rest" : "mcp";
}

const ZUGANG_KLARTEXT: Partial<Record<McpZugangArt, string>> = {
  zugangscode: "einen Schlüssel",
  kopfzeilen: "die vorgegebenen Kopfzeilen",
  anmeldung: "Benutzername und Passwort",
};

/** Zugangsfehler, die ueber einen Neustart sichtbar bleiben sollen (kein Verbindungstest moeglich). */
const ZUGANG_FEHLER_RE = /^Zugang abgelehnt oder abgelaufen/;

export interface McpDiensteDeps {
  registry: ToolRegistry;
  log?: (m: string) => void;
  /** Gateway fuer den Vorgangsschutz beim Versand (auch nachtraeglich ueber `setzeGateway`). */
  gateway?: VorgangGateway | null;
  /** Dokumenten-Ablage fuer Parameter vom Typ „datei“ (auch nachtraeglich ueber `setzeDateiQuelle`). */
  dateiQuelle?: DateiQuelle | null;
  /**
   * Nur fuer Tests (scripts/test-dienst-rest.mts): zusaetzliche Vorlagen, und
   * deren Basisadresse darf auf den eigenen Rechner zeigen (http://127.0.0.1).
   * Im Betrieb nie gesetzt: dann gelten nur die Vorlagen aus dem Code, nur https.
   */
  test?: { vorlagen?: DienstVorlage[]; lokalErlaubt?: boolean };
}

/** Eingabe fuer einen neuen Dienst (Einstellungen oder Zugangskarte im Chat). */
export interface McpHinzufuegen {
  name: string;
  url: string;
  art?: DienstArt;
  zugang: McpZugangArt;
  zugangscode?: string;
  kopfzeilen?: Record<string, string>;
  benutzer?: string;
  passwort?: string;
  clientId?: string;
  clientSecret?: string;
  tokenAdresse?: string;
  scope?: string;
  /**
   * Kennung eines bestehenden Dienstes, an dessen Stelle dieser tritt: Eintrag und Kurzname
   * bleiben, damit Workflows und Rueckkanal weiterlaufen; Adresse und Zugang sind neu.
   */
  ersetzt?: string;
}

function pruefeTokenAdresse(a: string | undefined): string {
  let u: URL;
  try {
    u = new URL((a ?? "").trim());
  } catch {
    throw new Error("Die Adresse für die Anmeldung ist keine gültige Internetadresse.");
  }
  if (u.protocol !== "https:" && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) throw new Error("Die Adresse für die Anmeldung muss mit https beginnen.");
  return u.toString();
}

export class McpDienste extends EventEmitter {
  private readonly laufend = new Map<string, Laufend>();
  private gestartet = false;

  private gateway: VorgangGateway | null;
  private dateiQuelle: DateiQuelle | null;

  constructor(private readonly deps: McpDiensteDeps) {
    super();
    this.gateway = deps.gateway ?? null;
    this.dateiQuelle = deps.dateiQuelle ?? null;
  }

  /** Gateway fuer den Vorgangsschutz. Ohne es wird nichts verschickt. */
  setzeGateway(gateway: VorgangGateway | null): void {
    this.gateway = gateway;
  }

  /** Dokumenten-Ablage anschliessen: loest Kennungen in PDF-Dateien auf. */
  setzeDateiQuelle(quelle: DateiQuelle | null): void {
    this.dateiQuelle = quelle;
  }

  private vorlagen(): DienstVorlage[] {
    return [...(this.deps.test?.vorlagen ?? []), ...DIENST_VORLAGEN];
  }

  /** REST-Vorlage eines gespeicherten Dienstes (ueber die Kennung der Vorlage). */
  private restVorlage(d: McpDienst): DienstVorlage | null {
    if (artVon(d) !== "rest" || !d.vorlage) return null;
    return this.vorlagen().find((v) => v.rest && v.id === d.vorlage) ?? null;
  }

  async start(): Promise<void> {
    if (this.gestartet) return;
    this.gestartet = true;
    const alle = await ladeDienste().catch(() => []);
    for (const { dienst, geheimnisse } of alle) this.laufend.set(dienst.id, { dienst, geheimnisse, verbindung: null, agentVerbunden: false, werkzeugNamen: [] });
    onOrgPolicyChange(() => {
      if (!featureEnabled("mcp.dienste")) void this.alleTrennen();
      else void this.alleVerbinden();
    });
    void this.alleVerbinden();
  }

  liste(): McpDienstAnzeige[] {
    return [...this.laufend.values()].map((l) => this.anzeige(l));
  }

  private async alleVerbinden(): Promise<void> {
    if (!featureEnabled("mcp.dienste")) return;
    for (const l of this.laufend.values()) {
      if (l.verbindung || l.agentVerbunden || l.restVerbunden) continue;
      await this.verbinde(l).catch(() => undefined);
    }
  }

  private async alleTrennen(): Promise<void> {
    for (const l of this.laufend.values()) await this.trenne(l);
    this.emit("aenderung", this.liste());
  }

  /** Neuen Dienst anlegen: verbinden, Werkzeuge lesen, speichern. Wirft bei Fehlern (nichts gespeichert). */
  async hinzufuegen(args: McpHinzufuegen): Promise<McpDienstAnzeige> {
    if (!featureEnabled("mcp.dienste")) throw new Error("Deine Organisation hat weitere Dienste abgeschaltet.");
    const name = args.name.trim();
    const url = args.url.trim();
    if (name.length < 2) throw new Error("Bitte einen Namen angeben.");
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error("Die Adresse ist keine gültige Internetadresse.");
    }
    if (u.protocol !== "https:" && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) throw new Error("Nur https-Adressen sind erlaubt.");
    // Zeigt die Adresse auf die Basisadresse einer REST-Vorlage, wird der Dienst
    // ueber diese Vorlage angebunden, gleich welche Art die Eingabe nennt. Andere
    // Adressen koennen nie zu einem REST-Dienst werden.
    const restV = restVorlageFuerAdresse(u.toString(), this.vorlagen());
    if (restV && args.zugang !== restV.zugang) throw new Error(`${restV.name} braucht als Zugang ${ZUGANG_KLARTEXT[restV.zugang] ?? "die Angaben aus der Vorlage"}.`);
    if (restV?.zugang === "zugangscode" && !args.zugangscode?.trim()) throw new Error("Bitte den Schlüssel eintragen.");
    const restKopfzeilen = new Set((restV?.kopfzeilen ?? []).map((k) => k.name.toLowerCase()));
    const art: DienstArt = restV ? "rest" : args.art === "a2a" ? "a2a" : "mcp";
    // Gleiche Adresse und Art = Zugang erneuern: Eintrag (id, slug, Werkzeugnamen)
    // bleibt, Zugang und Stand werden ersetzt. Kein Doppel-Eintrag.
    // `ersetzt` = der Nutzer stellt einen bestehenden Dienst bewusst auf eine andere Adresse um.
    const gleicheAdresse = [...this.laufend.values()].find((l) => artVon(l.dienst) === art && l.dienst.url === u.toString()) ?? null;
    const ersetzt = args.ersetzt ? (this.laufend.get(args.ersetzt) ?? null) : null;
    if (args.ersetzt && !ersetzt) throw new Error("Der Dienst, der ersetzt werden soll, ist nicht mehr verbunden.");
    if (ersetzt && gleicheAdresse && gleicheAdresse !== ersetzt) throw new Error(`Diese Adresse ist schon als „${gleicheAdresse.dienst.name}“ verbunden.`);
    const bisher = ersetzt ?? gleicheAdresse;
    // Kein Name doppelt: Im Chat muss klar sein, welcher Dienst gemeint ist.
    const andereNamen = [...this.laufend.values()].filter((l) => l !== bisher).map((l) => l.dienst.name);
    const nameFrei = !andereNamen.some((n) => gleicherDienstName(n, name));
    const vergeben = new Set([...this.laufend.values()].filter((l) => l !== bisher).map((l) => l.dienst.slug));
    const dienst: McpDienst = {
      id: bisher?.dienst.id ?? neueId(),
      art,
      ...(restV ? { vorlage: restV.id } : {}),
      name: nameFrei ? name : bisher && !andereNamen.some((n) => gleicherDienstName(n, bisher.dienst.name)) ? bisher.dienst.name : freierDienstName(name, andereNamen),
      slug: bisher?.dienst.slug ?? slugAus(name, vergeben),
      url: u.toString(),
      zugang: args.zugang,
      kopfzeilenNamen: args.zugang === "kopfzeilen" ? Object.keys(args.kopfzeilen ?? {}).filter((k) => Boolean(k) && (!restV || restKopfzeilen.has(k.trim().toLowerCase()))) : [],
      ...(args.zugang === "client" ? { tokenAdresse: pruefeTokenAdresse(args.tokenAdresse), ...(args.scope?.trim() ? { scope: args.scope.trim().slice(0, 500) } : {}) } : {}),
      erstelltAm: bisher?.dienst.erstelltAm ?? new Date().toISOString(),
      zuletztVerbunden: null,
      werkzeuge: 0,
      fehler: null,
    };
    const geheimnisse: McpGeheimnisse = {
      ...(args.zugang === "zugangscode" && args.zugangscode ? { zugangscode: args.zugangscode.trim() } : {}),
      ...(args.zugang === "kopfzeilen" && args.kopfzeilen
        ? {
            kopfzeilen: Object.fromEntries(
              Object.entries(args.kopfzeilen)
                // REST-Vorlage: nur die Kopfzeilen, die die Vorlage nennt.
                .filter(([k, v]) => k.trim() && v.trim() && (!restV || restKopfzeilen.has(k.trim().toLowerCase())))
                .map(([k, v]) => [k.trim(), v.trim()]),
            ),
          }
        : {}),
      ...(args.zugang === "anmeldung" ? { benutzer: (args.benutzer ?? "").trim(), passwort: args.passwort ?? "" } : {}),
      ...(args.zugang === "client" ? { clientId: (args.clientId ?? "").trim(), clientSecret: (args.clientSecret ?? "").trim() } : {}),
    };
    if (args.zugang === "anmeldung" && (!geheimnisse.benutzer || !geheimnisse.passwort)) throw new Error("Bitte Benutzername und Passwort angeben.");
    if (args.zugang === "client" && (!geheimnisse.clientId || !geheimnisse.clientSecret)) throw new Error("Bitte Client-ID und Client-Secret angeben.");
    const l: Laufend = { dienst, geheimnisse, verbindung: null, agentVerbunden: false, werkzeugNamen: [] };
    // Alte Verbindung erst trennen (gleiche Werkzeugnamen); scheitert der neue
    // Zugang, laeuft der alte Eintrag unveraendert weiter.
    if (bisher) await this.trenne(bisher);
    try {
      await this.verbinde(l, { werfen: true });
    } catch (err) {
      if (bisher) void this.verbinde(bisher).catch(() => undefined);
      throw err;
    }
    await speichereDienst(l.dienst, geheimnisse);
    this.laufend.set(dienst.id, l);
    this.emit("aenderung", this.liste());
    return this.anzeige(l);
  }

  /** Anzeigenamen aendern. Der Kurzname bleibt, damit Workflows und Rueckkanal weiterlaufen. */
  async umbenennen(id: string, neuerName: string): Promise<McpDienstAnzeige> {
    const l = this.laufend.get(id);
    if (!l) throw new Error("Dienst nicht gefunden.");
    const name = neuerName.trim().slice(0, 60);
    if (name.length < 2) throw new Error("Bitte einen Namen mit mindestens zwei Zeichen angeben.");
    const gleich = [...this.laufend.values()].find((x) => x !== l && gleicherDienstName(x.dienst.name, name));
    if (gleich) throw new Error(`„${gleich.dienst.name}“ heißt schon ein anderer Dienst.`);
    l.dienst = { ...l.dienst, name };
    await speichereDienst(l.dienst);
    // Der Name steht in Beschreibung und Rueckfrage jedes Werkzeugs: neu anmelden.
    if (l.verbindung && l.funktionen) this.meldeFunktionen(l, l.verbindung, l.funktionen);
    else if (l.agentVerbunden || l.restVerbunden) await this.verbinde(l);
    this.emit("aenderung", this.liste());
    return this.anzeige(l);
  }

  /** Funktionen eines verbundenen Werkzeugdienstes, wie der Dienst sie beschreibt; leer, wenn er keine nennt. */
  funktionen(id: string): McpWerkzeugBeschreibung[] {
    const l = this.laufend.get(id);
    return l?.verbindung ? [...(l.funktionen ?? [])] : [];
  }

  /**
   * Funktion eines Dienstes fuer AVA selbst aufrufen (Rueckkanal einrichten): Das Ergebnis geht
   * nicht ans Modell. Die Rueckfrage an den Nutzer stellt vorher das aufrufende Werkzeug.
   */
  async rufeFunktion(id: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpAufrufErgebnis> {
    const l = this.laufend.get(id);
    const v = l?.verbindung;
    if (!l || !v) throw new Error("Der Dienst ist gerade nicht verbunden.");
    const r = await this.mitFehlermeldung(l, () => v.aufrufen(name, args, signal));
    if (r.istFehler) throw new Error(`${l.dienst.name} meldet einen Fehler: ${verbergeAdresse(r.text).slice(0, 500) || "ohne Text"}`);
    return r;
  }

  async entfernen(id: string): Promise<void> {
    const l = this.laufend.get(id);
    if (!l) return;
    await this.trenne(l);
    this.laufend.delete(id);
    await entferneDienst(id);
    this.emit("aenderung", this.liste());
  }

  /** Verbindung erneuern und Werkzeugliste neu lesen. */
  async pruefen(id: string): Promise<McpDienstAnzeige> {
    const l = this.laufend.get(id);
    if (!l) throw new Error("Dienst nicht gefunden.");
    await this.trenne(l);
    await this.verbinde(l, { werfen: true });
    await speichereDienst(l.dienst);
    this.emit("aenderung", this.liste());
    return this.anzeige(l);
  }

  private anzeige(l: Laufend): McpDienstAnzeige {
    const art = artVon(l.dienst);
    if (art === "rest") {
      const offen = nichtFreigeschaltet(this.restVorlage(l.dienst));
      return {
        ...l.dienst,
        art: "mcp",
        anbindung: "rest",
        verbunden: l.restVerbunden === true,
        transport: l.restVerbunden ? "rest" : null,
        werkzeugNamen: [...l.werkzeugNamen],
        ungeprueft: l.restVerbunden === true && !l.dienst.zuletztVerbunden,
        ...(offen.length > 0 ? { offeneFunktionen: offen } : {}),
      };
    }
    return { ...l.dienst, art, anbindung: art, verbunden: art === "a2a" ? l.agentVerbunden : Boolean(l.verbindung), transport: art === "a2a" ? (l.agentVerbunden ? "a2a" : null) : (l.verbindung?.art ?? null), werkzeugNamen: [...l.werkzeugNamen] };
  }

  /** Werkzeuge eines Dienstes anmelden: Werkzeugliste, Workflow-Katalog, Versand, Rollen. */
  private melde(l: Laufend, gebaut: WerkzeugBau[]): void {
    this.meldeAb(l);
    for (const { tool, klasse, versand, rolle } of gebaut) {
      if (this.deps.registry.has(tool.name)) this.deps.registry.unregister(tool.name);
      this.deps.registry.register(tool);
      setzeWerkzeugArt(tool.name, klasse);
      // Versand: jede Sendung braucht eine eigene Freigabe durch den Menschen.
      if (versand) versandWerkzeugMelden(tool.name, { immerEinzeln: true });
      if (rolle) rolleMelden(tool.name, rolle);
      l.werkzeugNamen.push(tool.name);
    }
  }

  private meldeAb(l: Laufend): void {
    for (const n of l.werkzeugNamen) {
      this.deps.registry.unregister(n);
      versandWerkzeugVergessen(n);
      rolleVergessen(n);
    }
    l.werkzeugNamen = [];
  }

  /**
   * REST-Vorlage: Vorlage pruefen, Zugang testen (wenn der Anbieter dafuer einen
   * harmlosen Lesezugriff nennt), freigeschaltete Aufrufe als Werkzeuge anmelden.
   * Adressen und Aufrufe kommen aus der Vorlage im Code, nie aus dem Speicher.
   */
  private async verbindeRest(l: Laufend, opts: { werfen?: boolean } = {}): Promise<void> {
    const lokalErlaubt = this.deps.test?.lokalErlaubt === true;
    const geheim = geheimnisWerte(l.geheimnisse);
    try {
      const vorlage = this.restVorlage(l.dienst);
      const rest = vorlage?.rest;
      if (!vorlage || !rest) throw new Error("Für diesen Dienst gibt es in dieser Version von AVA keine Vorlage mehr. Bitte den Dienst entfernen.");
      const probleme = pruefeRestVorlage(vorlage, { lokalErlaubt });
      if (probleme.length > 0) throw new Error(`Die Vorlage für ${vorlage.name} ist fehlerhaft (${probleme[0]}).`);
      // Die Aufrufe gehen an die gespeicherte Adresse, aber nur, wenn die Vorlage sie nennt (echt oder zum Testen).
      const adresse = vorlagenAdressen(vorlage).find((x) => adresseEinheitlich(x) === adresseEinheitlich(l.dienst.url));
      const basis = basisadresse(vorlage, lokalErlaubt, adresse);
      if (!adresse) throw new Error("Die gespeicherte Adresse passt nicht zur Vorlage. Bitte den Dienst entfernen und neu verbinden.");
      const grenzen = { zeitlimitMs: rest.zeitlimitMs ?? REST_ZEITLIMIT_MS, maxBytes: rest.maxAntwortBytes ?? REST_MAX_ANTWORT_BYTES, geheim };
      // Wirft, wenn der Zugang fehlt oder unzulaessige Zeichen enthaelt.
      restZugangsKopfzeilen(vorlage, l.geheimnisse);
      let geprueft = false;
      if (rest.test) {
        await sende(baueTestAnfrage(basis, rest.test), restZugangsKopfzeilen(vorlage, l.geheimnisse), grenzen);
        geprueft = true;
      }
      const gebaut = baueRestWerkzeuge({
        dienst: l.dienst,
        vorlage,
        basis,
        senden: (anfrage, signal) =>
          this.mitFehlermeldung(l, async () => {
            const r = await sende(anfrage, restZugangsKopfzeilen(vorlage, l.geheimnisse), { ...grenzen, signal });
            // Erster gelungener Aufruf = der Zugang ist bestaetigt.
            if (!l.dienst.zuletztVerbunden) {
              l.dienst = { ...l.dienst, zuletztVerbunden: new Date().toISOString(), fehler: null };
              await speichereDienst(l.dienst).catch(() => undefined);
              this.emit("aenderung", this.liste());
            }
            return r;
          }),
        gateway: () => this.gateway,
        dateiQuelle: () => this.dateiQuelle,
        ...(this.deps.log ? { log: this.deps.log } : {}),
      });
      this.melde(l, gebaut);
      l.restVerbunden = true;
      // Ohne Verbindungstest bleibt ein frueher gemeldeter Zugangsfehler stehen,
      // bis ein Aufruf gelingt oder der Nutzer den Zugang neu eintraegt.
      const alterZugangsfehler = !geprueft && l.dienst.fehler && ZUGANG_FEHLER_RE.test(l.dienst.fehler) ? l.dienst.fehler : null;
      l.dienst = { ...l.dienst, werkzeuge: gebaut.length, ...(geprueft ? { zuletztVerbunden: new Date().toISOString() } : {}), fehler: alterZugangsfehler };
      this.deps.log?.(`[mcp-dienste] ${l.dienst.name}: ${gebaut.length} Werkzeuge aus der Vorlage${geprueft ? "" : " (Zugang ungeprüft)"}`);
      if (this.laufend.has(l.dienst.id)) {
        await speichereDienst(l.dienst).catch(() => undefined);
        this.emit("aenderung", this.liste());
      }
    } catch (err) {
      this.meldeAb(l);
      l.restVerbunden = false;
      const roh = err instanceof RestFehler && !err.zugang ? err.message : fehlerText(err);
      const text = ohneGeheimnisse(roh, geheim);
      l.dienst = { ...l.dienst, fehler: text };
      this.deps.log?.(`[mcp-dienste] ${l.dienst.name}: ${text}`);
      if (this.laufend.has(l.dienst.id)) this.emit("aenderung", this.liste());
      if (opts.werfen) throw new Error(text);
    }
  }

  private async verbinde(l: Laufend, opts: { werfen?: boolean } = {}): Promise<void> {
    if (artVon(l.dienst) === "a2a") return this.verbindeAgent(l, opts);
    if (artVon(l.dienst) === "rest") return this.verbindeRest(l, opts);
    const v = new McpVerbindung(l.dienst, l.geheimnisse);
    try {
      await v.verbinden();
      const beschreibungen = await v.werkzeuge();
      const anzahl = this.meldeFunktionen(l, v, beschreibungen);
      l.verbindung = v;
      l.dienst = { ...l.dienst, werkzeuge: anzahl, zuletztVerbunden: new Date().toISOString(), fehler: null };
      this.deps.log?.(`[mcp-dienste] ${l.dienst.name}: ${anzahl} Werkzeuge über ${v.art}`);
      if (this.laufend.has(l.dienst.id)) {
        await speichereDienst(l.dienst).catch(() => undefined);
        this.emit("aenderung", this.liste());
      }
    } catch (err) {
      await v.schliessen().catch(() => undefined);
      const text = fehlerText(err);
      l.dienst = { ...l.dienst, fehler: text };
      this.deps.log?.(`[mcp-dienste] ${l.dienst.name}: ${text}`);
      if (this.laufend.has(l.dienst.id)) this.emit("aenderung", this.liste());
      if (opts.werfen) throw new Error(text);
    }
  }

  /** Funktionen eines Werkzeugdienstes als AVA-Werkzeuge anmelden; liefert ihre Anzahl. */
  private meldeFunktionen(l: Laufend, v: McpVerbindung, beschreibungen: McpWerkzeugBeschreibung[]): number {
    const gebaut = baueWerkzeuge(l.dienst, beschreibungen, (name, args, signal) => this.mitFehlermeldung(l, () => v.aufrufen(name, args, signal)));
    this.melde(l, gebaut);
    l.funktionen = beschreibungen;
    return gebaut.length;
  }

  /** A2A: Agentenkarte laden, zwei Werkzeuge registrieren; keine stehende Verbindung. */
  private async verbindeAgent(l: Laufend, opts: { werfen?: boolean } = {}): Promise<void> {
    try {
      const karte = await agentenkarteLaden(l.dienst.url, await zugangsKopfzeilen(l.dienst, l.geheimnisse));
      const gebaut = baueAgentWerkzeuge(
        l.dienst,
        karte,
        (text, signal) => this.mitFehlermeldung(l, async () => auftragSenden(karte, await zugangsKopfzeilen(l.dienst, l.geheimnisse), text, { signal })),
        (taskId, signal) => this.mitFehlermeldung(l, async () => auftragStatus(karte, await zugangsKopfzeilen(l.dienst, l.geheimnisse), taskId, signal)),
      );
      for (const n of l.werkzeugNamen) this.deps.registry.unregister(n);
      l.werkzeugNamen = [];
      for (const { tool, klasse } of gebaut) {
        if (this.deps.registry.has(tool.name)) this.deps.registry.unregister(tool.name);
        this.deps.registry.register(tool);
        setzeWerkzeugArt(tool.name, klasse);
        l.werkzeugNamen.push(tool.name);
      }
      l.agentVerbunden = true;
      l.dienst = { ...l.dienst, werkzeuge: gebaut.length, zuletztVerbunden: new Date().toISOString(), fehler: null };
      this.deps.log?.(`[mcp-dienste] Agent ${l.dienst.name} (${karte.name}): ${karte.skills.length} Fähigkeiten`);
      if (this.laufend.has(l.dienst.id)) {
        await speichereDienst(l.dienst).catch(() => undefined);
        this.emit("aenderung", this.liste());
      }
    } catch (err) {
      const text = fehlerText(err);
      l.agentVerbunden = false;
      l.dienst = { ...l.dienst, fehler: text };
      this.deps.log?.(`[mcp-dienste] Agent ${l.dienst.name}: ${text}`);
      if (this.laufend.has(l.dienst.id)) this.emit("aenderung", this.liste());
      if (opts.werfen) throw new Error(text);
    }
  }

  /**
   * Joyce 2026-11-05: Ein abgelaufener oder ungueltiger Zugang muss sichtbar
   * werden — nicht nur als Werkzeugfehler im Chat. Zugangsfehler (401/403)
   * landen als `fehler` am Dienst (Karte in den Einstellungen, Warnband in
   * der App), und das Werkzeug sagt dem Modell, wo der Nutzer den Zugang
   * erneuert. Andere Fehler bleiben Werkzeugfehler ohne Dienst-Markierung.
   */
  private async mitFehlermeldung<T>(l: Laufend, f: () => Promise<T>): Promise<T> {
    try {
      const r = await f();
      if (l.dienst.fehler) {
        l.dienst = { ...l.dienst, fehler: null };
        // REST ohne Verbindungstest liest den Fehler nach einem Neustart aus dem Speicher.
        if (artVon(l.dienst) === "rest") await speichereDienst(l.dienst).catch(() => undefined);
        this.emit("aenderung", this.liste());
      }
      return r;
    } catch (err) {
      // Ein Dienst kann die gesendeten Angaben im Fehler wiederholen, auch die Empfangsadresse.
      const m = verbergeAdresse(err instanceof Error ? err.message : String(err));
      // REST kennt den Statuscode: nur 401/403 gelten als Zugangsfehler, nie ein
      // Wort im Antworttext. Die Art des Ausgangs bleibt am Fehler erhalten
      // (der Vorgangsschutz beim Versand braucht sie).
      const rest = err instanceof RestFehler ? err : null;
      const zugang = rest ? rest.zugang : /\b(401|403)\b|unauthori|forbidden|invalid[_ ]token|token.*(expired|abgelaufen)|abgelaufen/i.test(m);
      if (zugang) {
        const text = `Zugang abgelehnt oder abgelaufen (${verbergeAdresse(fehlerText(err))})`;
        l.dienst = { ...l.dienst, fehler: text };
        await speichereDienst(l.dienst).catch(() => undefined);
        this.emit("aenderung", this.liste());
        this.deps.log?.(`[mcp-dienste] ${l.dienst.name}: ${text}`);
        const meldung = `Der Zugang zu ${l.dienst.name} ist abgelaufen oder ungültig. Das Werkzeug kann erst wieder laufen, wenn der Nutzer unter Einstellungen → Verbindungen → Weitere Dienste den Zugangscode erneuert (Dienst entfernen und neu verbinden). Nicht erneut versuchen; dem Nutzer den Weg nennen.`;
        throw rest ? new RestFehler(meldung, rest.art, rest.status) : new Error(meldung);
      }
      if (rest) throw new RestFehler(`${l.dienst.name}: ${m}`, rest.art, rest.status);
      throw new Error(`${l.dienst.name}: ${verbergeAdresse(fehlerText(err))}`);
    }
  }

  private async trenne(l: Laufend): Promise<void> {
    this.meldeAb(l);
    l.agentVerbunden = false;
    l.restVerbunden = false;
    const v = l.verbindung;
    l.verbindung = null;
    if (v) await v.schliessen();
  }

  async stop(): Promise<void> {
    for (const l of this.laufend.values()) await this.trenne(l);
  }
}

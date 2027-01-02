// Heute-Liste: Dienst im Hauptprozess (docs/PLAN_DASHBOARD.md §3.1, §3.4, §3.5).
//
// Gleicht die Meldungen mit dem eigenen Speicher ab, reichert neue Anlaesse mit
// Kontakten und Relevanz an und liefert die Eintraege, die
// jetzt dran sind. Kein Modellaufruf: Der Satz zum Anlass ist die Ueberschrift
// der Meldung, die der Heartbeat bereits beurteilt und formuliert hat.
//
// Speicher: `userData/heute/eintraege.json`, klein (ein paar hundert Eintraege
// im Jahr), atomar geschrieben wie der Meldungen-Speicher. Enthaelt
// Personenbezug und liegt deshalb im Kontobereich, der bei Zuruecksetzen und
// Konto-Loeschung mit entfernt wird.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Alert } from "../../shared/types";
import {
  HEUTE_ABLAEUFE_LEER,
  HEUTE_EINSTELLUNGEN_STANDARD,
  HEUTE_TAGE,
  HEUTE_VORMERKEN_ABLAUF_TAGE,
  HEUTE_VORMERKEN_SPERRE_TAGE,
  type HeuteAblaeufe,
  type HeuteAnsicht,
  type HeuteArt,
  type HeuteEinstellungen,
  type HeuteEintrag,
  type HeuteKanal,
  type HeuteListe,
  type HeuteRueckmeldung,
  type HeuteSammelErgebnis,
  type HeuteSchrittArt,
  type HeuteTag,
  type HeuteUebergabe,
  type HeuteVerlauf,
  type HeuteVerlaufZustand,
  type HeuteVormerkErgebnis,
  type HeuteVormerkQuelle,
  type HeuteVormerkung,
} from "../../shared/heute-types";
import { inTagenAb, morgenAb, naechsterWerktagAb, tagesbeginn, terminText } from "../../shared/heute-termine";
import type { WorkflowExecution } from "../../shared/workflow-types";
import { angabenFuer, type PersonMitAngaben } from "./angaben";
import { uhrzeitMinuten } from "./eingabe";
import { UebergabenSpeicher, uebergabenAusLaeufen } from "./verlauf";
import { morgentext } from "./text";
import {
  ANRUF_ARTEN,
  VORGEMERKT,
  bezugAusText,
  gleichePerson,
  istVorgemerkt,
  nochGueltig,
  nurAbgang,
  personSchluessel,
  personUndWeg,
  staerke,
  waehle,
  wegFuerVorgemerkt,
  type GespeicherterEintrag,
  type KontakteFuerHeute,
  type Vormerkung,
} from "./auswahl";

const TAG_MS = 86_400_000;
/** Aelter als das gilt der Abgleich als veraltet; die naechste Abfrage stoesst ihn an. */
const ABGLEICH_ALT_MS = 10 * 60_000;
/** Kontakte und Relevanz eines offenen Eintrags werden einmal am Tag aufgefrischt. */
const ANREICHERUNG_ALT_MS = TAG_MS;
/**
 * Fehlt noch ein Weg, wird oefter nachgesehen (Befunde Patrick 2026-12-17 und PM-2026-0105): Der
 * Workflow merkt die Person oft vor, waehrend die Kontaktsuche noch laeuft. Mit festem Abstand stand
 * auf der Karte „keine Nummer und keine Adresse bekannt“, obwohl der Reiter „Personen“ LinkedIn,
 * Mail und Firmennummer schon zeigte. Direkt nach dem Vormerken alle fuenf Minuten, dann mit dem
 * Alter des Eintrags seltener, spaetestens stuendlich.
 */
const NACHSEHEN_FRUEHESTENS_MS = 5 * 60_000;
const NACHSEHEN_SPAETESTENS_MS = 60 * 60_000;
const hatWeg = (e: GespeicherterEintrag, art: HeuteKanal["art"]): boolean => [e.kanal, ...e.weitereKanaele].some((k) => k.art === art && !!k.wert);
function auffrischenNach(e: GespeicherterEintrag, jetzt: number): number {
  const unvollstaendig = e.kanal.art === "keiner" || (istVorgemerkt(e) && !!e.person && !(hatWeg(e, "linkedin") && hatWeg(e, "mail")));
  if (!unvollstaendig || e.festgehaltenAm) return ANREICHERUNG_ALT_MS;
  const alter = jetzt - Math.max(Date.parse(e.erstelltAt), Date.parse(e.signalAm) || 0);
  return Math.min(NACHSEHEN_SPAETESTENS_MS, Math.max(NACHSEHEN_FRUEHESTENS_MS, alter / 6));
}
/** Alter, Anteile und Rollendauer aendern sich selten: je Firma hoechstens zweimal am Tag abrufen. */
const ANGABEN_ALT_MS = TAG_MS / 2;
/** Je Abgleich hoechstens so viele Firmen beim Gateway nachfragen. */
const FIRMEN_JE_LAUF = 12;
const AUFBEWAHREN_TAGE = 120;
/** So lange ruht eine Firma nach „Firma passt nicht“ oder „schon in Kontakt“. */
const FIRMEN_RUHE_TAGE = 90;
/** Eine Statuswarnung (Insolvenz, Loeschung) sperrt die Firma so lange fuer Anrufe. */
const STATUS_SPERRE_TAGE = 180;
/** „Anlass uninteressant“: dieselbe Meldungsart ruht bei dieser Firma so lange. */
const ANLASS_RUHE_TAGE = 30;
/** Wartende Entscheidungen werden hoechstens so oft neu abgefragt (ausser nach einem Ereignis). */
const ENTSCHEIDUNGEN_ALT_MS = 10 * 60_000;

/**
 * Eine Entscheidung, die schon auf den Nutzer wartet (H4): offene Workflow-Freigabe,
 * LinkedIn-Leads, heisse Radar-Treffer. Kommt aus dem Kern, wird hier nur eingeordnet.
 */
export interface HeuteEntscheidung {
  /** Stabil je Sache: `freigabe:<id>`, `lead`, `radar`. */
  schluessel: string;
  art: Exclude<HeuteArt, "anruf" | "vorgemerkt">;
  titel: string;
  text: string;
  /** Seite, auf der entschieden wird, z. B. `/workflows`. */
  ziel: string;
  anzahl: number;
  /** ISO: seit wann die Sache wartet (fuer „heute“, „gestern“). */
  seit: string;
}

/** Fester Rang der Entscheidungen: Freigaben halten einen Lauf auf und verfallen, darum oben. */
const ENTSCHEIDUNG_RANG: Record<HeuteEntscheidung["art"], number> = { freigabe: 95, lead: 50, radar: 40 };

/** Persoenliche Einstellung der Liste; fehlende oder kaputte Werte fallen auf den Standard. */
export class HeuteEinstellungenStore {
  private readonly path: string;
  private cache: HeuteEinstellungen | null = null;

  constructor(dir: string) {
    this.path = join(dir, "settings.json");
  }

  get(): HeuteEinstellungen {
    if (this.cache) return this.cache;
    const std = HEUTE_EINSTELLUNGEN_STANDARD;
    try {
      const roh = existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Partial<HeuteEinstellungen>) : {};
      this.cache = {
        an: roh.an !== false,
        startansicht: roh.startansicht !== false,
        ansicht: roh.ansicht === "karten" ? "karten" : "liste",
        arten: { anruf: roh.arten?.anruf !== false, freigabe: roh.arten?.freigabe !== false, lead: roh.arten?.lead !== false, radar: roh.arten?.radar !== false, vorgemerkt: roh.arten?.vorgemerkt !== false },
        telegram: { an: roh.telegram?.an === true, uhrzeit: uhrzeitMinuten(roh.telegram?.uhrzeit) !== null ? String(roh.telegram!.uhrzeit).trim() : std.telegram.uhrzeit },
      };
    } catch {
      this.cache = { ...std, arten: { ...std.arten }, telegram: { ...std.telegram } };
    }
    return this.cache;
  }

  set(patch: { an?: boolean; startansicht?: boolean; ansicht?: HeuteAnsicht; arten?: Partial<Record<HeuteArt, boolean>>; telegram?: { an?: boolean; uhrzeit?: string } }): HeuteEinstellungen {
    const alt = this.get();
    const next: HeuteEinstellungen = {
      an: patch.an ?? alt.an,
      startansicht: patch.startansicht ?? alt.startansicht,
      ansicht: patch.ansicht ?? alt.ansicht,
      arten: { ...alt.arten, ...(patch.arten ?? {}) },
      telegram: {
        an: patch.telegram?.an ?? alt.telegram.an,
        // Eine unlesbare Uhrzeit aendert nichts.
        uhrzeit: uhrzeitMinuten(patch.telegram?.uhrzeit) !== null ? patch.telegram!.uhrzeit!.trim() : alt.telegram.uhrzeit,
      },
    };
    this.cache = next;
    try {
      mkdirSync(join(this.path, ".."), { recursive: true });
      writeFileSync(this.path, JSON.stringify(next, null, 2), "utf8");
    } catch {
      /* best-effort */
    }
    return next;
  }
}

/** Der Stand vor einem Schritt: alles, was `rueckmeldung` und `anrufeSpaeter` veraendern koennen. */
interface Vorher {
  eintraege: GespeicherterEintrag[];
  entscheidung?: { bis: string; anzahl: number } | null;
  /** Neu auf die Ausschlussliste gekommene Person. */
  ausschluss?: { companyId: string; schluessel: string };
  firmenRuhe?: { companyId: string; bis: string | null };
  artRuhe?: { schluessel: string; bis: string | null };
}

interface Schritt {
  /** Eigene Kennung, damit zwei Geraete nie verschiedene Schritte zuruecknehmen. */
  sid: string;
  /** Eintrag (bei „Alle Anrufe auf morgen“ der erste). */
  id: string;
  name: string;
  art: HeuteSchrittArt;
  anzahl: number;
  /** Fehlt bei aelteren Schritten des Tages: die zaehlen noch, lassen sich aber nicht mehr zuruecknehmen. */
  vorher?: Vorher;
}

/** So viele Schritte des Tages lassen sich zuruecknehmen; gezaehlt werden mehr. */
const ZURUECK_SCHRITTE = 20;
const SCHRITTE_MAX = 500;
/** So viele Tage reicht das Gedaechtnis der Serie. */
const SERIE_TAGE = 400;

interface Datei {
  version: 1;
  eintraege: GespeicherterEintrag[];
  /** companyId → Personen, die der Nutzer als falsch abgelehnt hat. */
  personenAusschluss: Record<string, string[]>;
  /** companyId → ISO, bis wann die Firma nach einer Ablehnung ruht. */
  firmenRuhe: Record<string, string>;
  /** `companyId|Meldungsart` → ISO, bis wann diese Art von Anlass bei der Firma ruht. */
  artRuhe: Record<string, string>;
  /** Schluessel einer Entscheidung → bis wann sie zurueckgestellt ist und wie viele es da waren. */
  entscheidungSpaeter: Record<string, { bis: string; anzahl: number }>;
  /** Kalendertag (JJJJ-MM-TT, Ortszeit), an dem der Morgentext zuletzt geprueft und erledigt wurde. */
  morgentextAm?: string | null;
  /** Schritte des laufenden Tages (Fortschritt, Tagesbilanz, Zuruecknehmen). */
  verlauf?: { tag: string; schritte: Schritt[] };
  /** Je Tag: standen Eintraege offen, oder wurde etwas bearbeitet? Ein Tag ohne Vermerk unterbricht die Serie nicht. */
  tage?: Record<string, "offen" | "bearbeitet">;
  stand: string | null;
}

export interface HeuteDeps {
  dir: string;
  /** Sichtbare Meldungen (nicht verworfen), wie `AlertsStore.list()`. */
  alerts: () => Alert[];
  /** Kontakte einer Firma; "nicht_im_bestand" = Firma gehoert nicht (mehr) zu den eigenen; null = gerade nicht abrufbar. */
  kontakte: (companyId: string) => Promise<KontakteFuerHeute | "nicht_im_bestand" | null>;
  /** Personen der Firma mit Alter, Beteiligung und Rollendauer (nur lesen, nichts anstossen); null = gerade nicht abrufbar. */
  angaben?: (companyId: string) => Promise<PersonMitAngaben[] | null>;
  /** Gespeicherte Workflow-Laeufe seit einem Zeitpunkt: Quelle des Verlaufs fuer die Zeit vor dem eigenen Protokoll. */
  laeufe?: (seitMs: number) => WorkflowExecution[];
  /** RelevanzWert.rang je Firma (1 bis 10); fehlende Firmen bleiben unbewertet. */
  relevanz: (companyIds: string[]) => Promise<Map<string, number>>;
  angemeldet: () => boolean;
  /** Wartende Entscheidungen (H4); fehlt die Angabe, gibt es nur Anrufe. */
  entscheidungen?: () => Promise<HeuteEntscheidung[]>;
  /** Persoenliche Einstellung; fehlt sie, gilt der Standard. */
  einstellungen?: () => HeuteEinstellungen;
  /** Organisations-Vorgabe: false blendet die Liste ganz aus. */
  erlaubt?: () => boolean;
  /** Rueckmeldung an die Relevanz der Firma (H5), z. B. `firma.heute.erledigt`. */
  signal?: (art: string, companyId: string) => void;
  /** Morgentext verschicken (H7, Telegram); fehlt die Angabe oder ist der Kanal nicht bereit, passiert nichts. */
  morgentext?: { bereit: () => boolean; senden: (text: string) => Promise<void> };
  /** Ablaeufe rund um jetzt (gleich faellig, unterwegs, eben fertig); fehlt die Angabe, bleibt der Block leer. */
  ablaeufe?: () => HeuteAblaeufe;
  /** Wird gerufen, wenn sich die sichtbare Liste geaendert hat (Live-Ereignis). */
  geaendert: () => void;
  jetzt?: () => number;
  log?: (m: string) => void;
}

const leer = (): Datei => ({ version: 1, eintraege: [], personenAusschluss: {}, firmenRuhe: {}, artRuhe: {}, entscheidungSpaeter: {}, stand: null });
/** Kalendertag (JJJJ-MM-TT, Ortszeit). */
const kalendertag = (ms: number): string => {
  const t = new Date(ms);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};
const objekt = <T>(v: unknown): Record<string, T> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, T>) : {});

export class HeuteDienst {
  private readonly path: string;
  private daten: Datei | null = null;
  private lauf: Promise<void> | null = null;
  private nochmal = false;
  private statusGesperrt = new Set<string>();
  private entscheidungen: HeuteEntscheidung[] = [];
  private entscheidungenAt = 0;
  private entscheidungenFrisch = true;
  /** Hat dieser Prozess schon einmal abgeglichen? Die Entscheidungen leben nur im Speicher. */
  private abgeglichen = false;
  private readonly uebergaben: UebergabenSpeicher;
  private readonly angabenMerker = new Map<string, { am: number; personen: PersonMitAngaben[] }>();
  /** Bis hierhin ist geprueft, ob ein zurueckgestellter Eintrag wieder dran ist. */
  private faelligGeprueft: number;

  constructor(private readonly deps: HeuteDeps) {
    this.path = join(deps.dir, "eintraege.json");
    this.uebergaben = new UebergabenSpeicher(deps.dir, () => this.jetzt(), deps.log);
    this.faelligGeprueft = this.jetzt();
  }

  private jetzt(): number {
    return this.deps.jetzt?.() ?? Date.now();
  }

  private lade(): Datei {
    if (this.daten) return this.daten;
    try {
      if (existsSync(this.path)) {
        const roh = JSON.parse(readFileSync(this.path, "utf8")) as Partial<Datei>;
        this.daten = {
          version: 1,
          eintraege: Array.isArray(roh.eintraege) ? roh.eintraege.filter((e) => e && typeof e.id === "string" && typeof e.sourceRef === "string") : [],
          personenAusschluss: objekt<string[]>(roh.personenAusschluss),
          firmenRuhe: objekt<string>(roh.firmenRuhe),
          artRuhe: objekt<string>(roh.artRuhe),
          entscheidungSpaeter: objekt<{ bis: string; anzahl: number }>(roh.entscheidungSpaeter),
          morgentextAm: typeof roh.morgentextAm === "string" ? roh.morgentextAm : null,
          ...(typeof roh.verlauf?.tag === "string" && Array.isArray(roh.verlauf.schritte) ? { verlauf: { tag: roh.verlauf.tag, schritte: roh.verlauf.schritte.filter((x) => x && typeof x.sid === "string" && typeof x.id === "string") } } : {}),
          tage: objekt<"offen" | "bearbeitet">(roh.tage),
          stand: typeof roh.stand === "string" ? roh.stand : null,
        };
        return this.daten;
      }
    } catch (err) {
      this.deps.log?.(`[heute] Speicher nicht lesbar, beginne leer: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.daten = leer();
    return this.daten;
  }

  /** false = nicht gespeichert; der Grund steht im Protokoll. */
  private schreibe(): boolean {
    if (!this.daten) return false;
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.daten), "utf8");
      renameSync(tmp, this.path);
      return true;
    } catch (err) {
      this.deps.log?.(`[heute] Speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  private gesperrt(jetzt: number): Set<string> {
    const s = new Set(this.statusGesperrt);
    for (const [companyId, bis] of Object.entries(this.lade().firmenRuhe)) if (Date.parse(bis) > jetzt) s.add(companyId);
    return s;
  }

  private einstellung(): HeuteEinstellungen {
    return this.deps.einstellungen?.() ?? HEUTE_EINSTELLUNGEN_STANDARD;
  }

  private an(): boolean {
    return this.deps.erlaubt?.() !== false && this.einstellung().an;
  }

  private gesperrteArt(jetzt: number): Set<string> {
    return new Set(Object.entries(this.lade().artRuhe).filter(([, bis]) => Date.parse(bis) > jetzt).map(([k]) => k));
  }

  /** Anrufe und wartende Entscheidungen zusammen, nach Rang. Keine Obergrenze: die Liste zeigt alles und scrollt. */
  private zusammen(jetzt: number): { eintraege: HeuteEintrag[]; wartend: number } {
    const e = this.einstellung();
    if (!this.an()) return { eintraege: [], wartend: 0 };
    const d = this.lade();
    // Anrufe aus Meldungen und vorgemerkte Anrufe haben je einen eigenen Schalter.
    const anrufe =
      e.arten.anruf || e.arten.vorgemerkt
        ? waehle(d.eintraege, jetzt, this.gesperrt(jetzt), this.gesperrteArt(jetzt))
            .oben.filter((x) => (istVorgemerkt(x) ? e.arten.vorgemerkt : e.arten.anruf))
            .map((x) => fuerOberflaeche(x, x.rangWert))
        : [];
    const entscheidungen = this.entscheidungen
      .filter((x) => e.arten[x.art] && x.anzahl > 0)
      .filter((x) => {
        // Zurueckgestellt bis zum Termin, ausser es sind inzwischen mehr geworden.
        const sp = d.entscheidungSpaeter[x.schluessel];
        return !sp || Date.parse(sp.bis) <= jetzt || x.anzahl > sp.anzahl;
      })
      .map(entscheidungFuerOberflaeche);
    const alle = [...anrufe, ...entscheidungen].sort((a, b) => b.rang - a.rang);
    return { eintraege: alle, wartend: alle.length };
  }

  /** Die Liste, wie sie jetzt gilt. Stoesst einen Abgleich an, wenn der letzte alt ist. */
  liste(): HeuteListe {
    const d = this.lade();
    const jetzt = this.jetzt();
    // Nach jedem Start einmal abgleichen, auch wenn der gespeicherte Stand frisch ist:
    // Sonst fehlten die wartenden Entscheidungen bis zum naechsten Ereignis (Befund aus
    // der Probe in der echten App: 15 heisse Radar-Treffer, kein Eintrag).
    if (!this.abgeglichen || !d.stand || jetzt - Date.parse(d.stand) > ABGLEICH_ALT_MS) this.anstossen();
    const { startansicht, ansicht } = this.einstellung();
    return { an: this.an(), ...this.zusammen(jetzt), stand: d.stand, startansicht, ansicht, tag: this.tag(jetzt) };
  }

  private schritteHeute(jetzt: number): Schritt[] {
    const v = this.lade().verlauf;
    return v && v.tag === kalendertag(jetzt) ? v.schritte : [];
  }

  /** Was heute geschafft ist, fuer Fortschritt, Tagesbilanz und Serie der Wisch-Ansicht. */
  private tag(jetzt: number): HeuteTag {
    const schritte = this.schritteHeute(jetzt);
    const letzter = schritte.at(-1);
    const heute = kalendertag(jetzt);
    let serie = 0;
    for (const [tag, was] of Object.entries(this.lade().tage ?? {}).sort(([a], [b]) => (a < b ? 1 : -1))) {
      if (was === "bearbeitet") serie += 1;
      else if (tag !== heute) break; // heute ist noch nicht vorbei
    }
    return {
      schritte: schritte.map(({ id, art, anzahl }) => ({ id, art, anzahl })),
      zurueck: letzter?.vorher ? { schritt: letzter.sid, id: letzter.id, name: letzter.name } : null,
      serie,
    };
  }

  /** Fuer die Serie: Heute standen Eintraege offen. Samstag und Sonntag zaehlen nur, wenn etwas bearbeitet wurde. */
  private tagVermerken(jetzt: number): void {
    const tage = (this.lade().tage ??= {});
    const heute = kalendertag(jetzt);
    if (this.schritteHeute(jetzt).some((s) => s.art !== "spaeter")) tage[heute] = "bearbeitet";
    else if ([0, 6].includes(new Date(jetzt).getDay())) delete tage[heute];
    else if (tage[heute] !== undefined || this.zusammen(jetzt).eintraege.length > 0) tage[heute] = "offen";
    const alle = Object.keys(tage).sort();
    for (const t of alle.slice(0, Math.max(0, alle.length - SERIE_TAGE))) delete tage[t];
  }

  private schrittMerken(s: Omit<Schritt, "sid">, jetzt: number): Schritt {
    const d = this.lade();
    const schritt: Schritt = { sid: randomUUID(), ...s };
    const schritte = [...this.schritteHeute(jetzt), schritt].slice(-SCHRITTE_MAX);
    for (const alt of schritte.slice(0, -ZURUECK_SCHRITTE)) delete alt.vorher;
    d.verlauf = { tag: kalendertag(jetzt), schritte };
    this.tagVermerken(jetzt);
    return schritt;
  }

  private schrittStreichen(schritt: Schritt, jetzt: number): void {
    const d = this.lade();
    d.verlauf = { tag: kalendertag(jetzt), schritte: this.schritteHeute(jetzt).filter((s) => s !== schritt) };
    this.tagVermerken(jetzt);
  }

  /** Den Stand vor einem Schritt wiederherstellen. An Ort und Stelle: Ein laufender Abgleich haelt dieselben Objekte. */
  private zurueckspielen(s: Schritt): void {
    const d = this.lade();
    const v = s.vorher;
    if (!v) return;
    for (const alt of v.eintraege) {
      const kopie = structuredClone(alt);
      const e = d.eintraege.find((x) => x.id === alt.id);
      if (!e) {
        d.eintraege.push(kopie);
        continue;
      }
      for (const k of Object.keys(e)) if (!(k in kopie)) delete (e as unknown as Record<string, unknown>)[k];
      Object.assign(e, kopie);
    }
    if (v.entscheidung) d.entscheidungSpaeter[s.id] = v.entscheidung;
    else if (v.entscheidung === null) delete d.entscheidungSpaeter[s.id];
    if (v.ausschluss) {
      const rest = (d.personenAusschluss[v.ausschluss.companyId] ?? []).filter((x) => x !== v.ausschluss!.schluessel);
      if (rest.length > 0) d.personenAusschluss[v.ausschluss.companyId] = rest;
      else delete d.personenAusschluss[v.ausschluss.companyId];
    }
    if (v.firmenRuhe?.bis) d.firmenRuhe[v.firmenRuhe.companyId] = v.firmenRuhe.bis;
    else if (v.firmenRuhe) delete d.firmenRuhe[v.firmenRuhe.companyId];
    if (v.artRuhe?.bis) d.artRuhe[v.artRuhe.schluessel] = v.artRuhe.bis;
    else if (v.artRuhe) delete d.artRuhe[v.artRuhe.schluessel];
  }

  /**
   * Den letzten Schritt des Tages zuruecknehmen: Der Eintrag steht wieder da wie zuvor, samt Ruhe der
   * Firma und ausgeschlossener Person. `schritt` ist der Schritt, den der Nutzer vor sich hatte; kam
   * inzwischen ein anderer dazu (zweites Geraet, Chat), passiert nichts.
   */
  zuruecknehmen(schritt?: string): { liste: HeuteListe; zurueck: string | null } {
    const jetzt = this.jetzt();
    const letzter = this.schritteHeute(jetzt).at(-1);
    if (!letzter?.vorher || (schritt !== undefined && letzter.sid !== schritt)) return { liste: this.liste(), zurueck: null };
    this.zurueckspielen(letzter);
    this.schrittStreichen(letzter, jetzt);
    this.schreibe();
    this.deps.geaendert();
    return { liste: this.liste(), zurueck: letzter.name };
  }

  /**
   * Abgleich im Hintergrund; mehrere Anstoesse waehrend eines Laufs ergeben genau einen
   * weiteren. `entscheidungen` verlangt, die wartenden Entscheidungen frisch abzufragen
   * (nach einer Freigabe, einer Lead- oder Radar-Entscheidung).
   */
  anstossen(opt: { entscheidungen?: boolean } = {}): void {
    if (opt.entscheidungen) this.entscheidungenFrisch = true;
    if (this.lauf) {
      this.nochmal = true;
      return;
    }
    this.lauf = this.abgleichen()
      .catch((err) => this.deps.log?.(`[heute] Abgleich fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.lauf = null;
        if (this.nochmal) {
          this.nochmal = false;
          this.anstossen();
        }
      });
  }

  /** Fuer Tests und das Chat-Werkzeug: auf einen laufenden Abgleich warten. */
  async fertig(): Promise<void> {
    while (this.lauf) await this.lauf;
  }

  private fingerabdruck(): string {
    const { eintraege, wartend } = this.zusammen(this.jetzt());
    return JSON.stringify([wartend, eintraege.map((e) => [e.id, e.person?.name ?? null, e.kanal, e.weitereKanaele, e.firma ?? null, e.vielleicht ?? null, e.anzahl ?? null, e.grund, e.angaben ?? null])]);
  }

  /** Personen der Firma mit ihren Angaben; null = nicht abrufbar (dann bleibt, was am Eintrag steht). */
  private async angabenLesen(companyId: string, frisch = false): Promise<PersonMitAngaben[] | null> {
    if (!this.deps.angaben) return null;
    const jetzt = this.jetzt();
    const da = this.angabenMerker.get(companyId);
    if (da && !frisch && jetzt - da.am < ANGABEN_ALT_MS) return da.personen;
    const personen = await this.deps.angaben(companyId).catch(() => null);
    if (personen) this.angabenMerker.set(companyId, { am: jetzt, personen });
    return personen ?? da?.personen ?? null;
  }

  async abgleichen(): Promise<void> {
    if (!this.deps.angemeldet()) return;
    const d = this.lade();
    const jetzt = this.jetzt();
    const vorher = this.fingerabdruck();
    const alerts = this.deps.alerts();
    const jeRef = new Map(alerts.map((a) => [a.sourceRef, a]));

    // Firmen mit frischer Statuswarnung werden nie als Anruf empfohlen.
    this.statusGesperrt = firmenMitStatuswarnung(alerts, jetzt);

    // 1. Neue Anlaesse aus den Meldungen uebernehmen.
    const bekannt = new Set(d.eintraege.map((e) => e.sourceRef));
    for (const a of alerts) {
      if (!ANRUF_ARTEN.has(a.kind) || !a.companyId || bekannt.has(a.sourceRef)) continue;
      if (jetzt - Date.parse(a.createdAt) > HEUTE_TAGE * TAG_MS) continue;
      const st = staerke(a, a.bezug ?? null);
      if (st <= 0) continue;
      const iso = new Date(jetzt).toISOString();
      d.eintraege.push({
        id: createHash("sha1").update(a.sourceRef).digest("hex").slice(0, 16),
        sourceRef: a.sourceRef,
        alertId: a.id,
        companyId: a.companyId,
        companyName: a.companyName,
        signalArt: a.kind,
        signalAm: a.createdAt,
        grund: a.headline,
        einordnung: a.rationale,
        quellen: (a.quellen ?? []).slice(0, 5),
        staerke: st,
        bereit: false,
        angereichertAt: null,
        person: null,
        kanal: { art: "keiner", wert: null },
        weitereKanaele: [],
        relevanz: null,
        zustand: "offen",
        faelligAb: null,
        ablehnGrund: null,
        erstelltAt: iso,
        geaendertAt: iso,
      });
    }

    // 2. Anreichern: neue Eintraege und solche, deren Kontaktstand aelter als ein Tag ist.
    const gesperrt = this.gesperrt(jetzt);
    const offen = d.eintraege.filter(
      (e) =>
        (e.zustand === "offen" || e.zustand === "spaeter") &&
        !gesperrt.has(e.companyId) &&
        nochGueltig(e, jetzt) &&
        // Kontaktwechsel aus aelteren Versionen einmal neu beurteilen (reiner Abgang ohne Ansprechpartner).
        (!e.bereit ||
          !e.angereichertAt ||
          jetzt - Date.parse(e.angereichertAt) > auffrischenNach(e, jetzt) ||
          // Eintraege aus der Zeit vor den Firmenangaben einmal nachziehen.
          (e.firma === undefined && !e.festgehaltenAm) ||
          // Eintraege aus der Zeit vor der Firmenwebsite einmal nachziehen.
          (e.firma != null && e.firma.website === undefined && !e.festgehaltenAm) ||
          // Eintraege aus der Zeit vor den Personenangaben einmal nachziehen.
          (!!this.deps.angaben && !!e.person && e.angaben === undefined) ||
          (e.signalArt === "contact-change" && e.ohneZiel === undefined)),
    );
    // Neueste Signale zuerst, damit ein frischer Anlass nicht hinter alten wartet.
    offen.sort((a, b) => Date.parse(b.signalAm) - Date.parse(a.signalAm));
    const alleFirmen = [...new Set(offen.map((e) => e.companyId))];
    const firmen = alleFirmen.slice(0, FIRMEN_JE_LAUF);
    let fortschritt = false;
    if (firmen.length > 0) {
      const relevanz = await this.deps.relevanz(firmen).catch(() => new Map<string, number>());
      for (const companyId of firmen) {
        const [k, personen] = await Promise.all([this.deps.kontakte(companyId).catch(() => null), this.angabenLesen(companyId)]);
        const eintraege = offen.filter((e) => e.companyId === companyId);
        if (k === "nicht_im_bestand") {
          for (const e of eintraege) {
            if (bleibtOhneFirma(e)) {
              // Wege, Anlass und Angaben stehen am Eintrag; mehr ist hier nicht zu holen.
              e.angereichertAt = new Date(jetzt).toISOString();
              e.angaben ??= null;
              e.firma ??= null;
              continue;
            }
            e.zustand = "entfallen";
            e.geaendertAt = new Date(jetzt).toISOString();
          }
          fortschritt = true;
          continue;
        }
        if (!k) continue; // gerade nicht abrufbar: beim naechsten Abgleich erneut
        const ausschluss = new Set(d.personenAusschluss[companyId] ?? []);
        for (const e of eintraege) {
          if (istVorgemerkt(e)) {
            anreichernVorgemerkt(e, k, ausschluss, relevanz.get(companyId) ?? e.relevanz, jetzt);
            angabenSetzen(e, personen);
            fortschritt = true;
            continue;
          }
          const a = jeRef.get(e.sourceRef);
          const bezug = a?.bezug ?? bezugAusText(`${e.grund} ${e.einordnung}`, k);
          const w = personUndWeg(bezug, k, ausschluss);
          if (e.person?.name !== w.person?.name) e.angaben = null;
          e.person = w.person;
          angabenSetzen(e, personen);
          e.kanal = w.kanal;
          e.weitereKanaele = w.weitereKanaele;
          e.firma = w.firma;
          e.vielleicht = w.vielleicht;
          // Ist nur jemand gegangen und bleibt niemand, den man anrufen koennte, ist das kein Anruf.
          e.ohneZiel = nurAbgang(bezug) && !w.person;
          e.relevanz = relevanz.get(companyId) ?? e.relevanz;
          e.bereit = true;
          e.angereichertAt = new Date(jetzt).toISOString();
          fortschritt = true;
        }
      }
    }

    // 3. Wartende Entscheidungen: nach einem Ereignis sofort, sonst alle zehn Minuten.
    if (this.deps.entscheidungen && (this.entscheidungenFrisch || jetzt - this.entscheidungenAt > ENTSCHEIDUNGEN_ALT_MS)) {
      this.entscheidungenFrisch = false;
      try {
        this.entscheidungen = await this.deps.entscheidungen();
        this.entscheidungenAt = jetzt;
      } catch (err) {
        // Nicht abrufbar: der letzte bekannte Stand bleibt stehen.
        this.deps.log?.(`[heute] Entscheidungen nicht abrufbar: ${err instanceof Error ? err.message : String(err)}`);
      }
      // Erledigte Sachen brauchen keinen Zurueckstell-Vermerk mehr.
      const da = new Set(this.entscheidungen.map((x) => x.schluessel));
      for (const k of Object.keys(d.entscheidungSpaeter)) if (!da.has(k)) delete d.entscheidungSpaeter[k];
    }

    // 4. Aufraeumen und speichern.
    // Erledigte oder abgelehnte Vormerkungen bleiben, solange sie dieselbe Quelle sperren (90 Tage
    // ab Erledigt), auch wenn sie aelter als die uebliche Aufbewahrung sind.
    d.eintraege = d.eintraege.filter(
      (e) => jetzt - Date.parse(e.erstelltAt) < AUFBEWAHREN_TAGE * TAG_MS || (istVorgemerkt(e) && (e.zustand === "erledigt" || e.zustand === "verworfen") && jetzt - Date.parse(e.geaendertAt) < HEUTE_VORMERKEN_SPERRE_TAGE * TAG_MS),
    );
    for (const [companyId, bis] of Object.entries(d.firmenRuhe)) if (Date.parse(bis) <= jetzt) delete d.firmenRuhe[companyId];
    for (const [k, bis] of Object.entries(d.artRuhe)) if (Date.parse(bis) <= jetzt) delete d.artRuhe[k];
    d.stand = new Date(jetzt).toISOString();
    this.tagVermerken(jetzt);
    this.abgeglichen = true;
    this.schreibe();
    if (this.fingerabdruck() !== vorher) this.deps.geaendert();
    // Blieben Firmen wegen der Obergrenze je Lauf uebrig, gleich weitermachen; aber nur,
    // wenn dieser Lauf etwas geschafft hat (sonst Dauerschleife bei einem Gateway-Ausfall).
    if (fortschritt && alleFirmen.length > firmen.length) this.nochmal = true;
  }

  /**
   * Zurueckgestellt wird auf einen Tag, ab 00:00 Uhr Ortszeit (PM-2026-0094); aeltere Fassungen der
   * Web-App schicken 9 Uhr dieses Tages. Unlesbares oder vergangenes Datum heisst „morgen“, mehr
   * als 60 Tage gibt es nicht. Eine spaetere Uhrzeit am selben Tag bleibt, wie sie ist.
   */
  private spaeterBis(bis: string, jetzt: number): string {
    const t = Date.parse(bis);
    if (!Number.isFinite(t) || t <= jetzt) return morgenAb(new Date(jetzt)).toISOString();
    const tag = tagesbeginn(new Date(Math.min(t, inTagenAb(60, new Date(jetzt)).getTime()))).getTime();
    return new Date(tag > jetzt ? tag : t).toISOString();
  }

  /** Einen Anruf auf einen Tag legen; vorgemerkte Anrufe nehmen ihren Ablauf mit (wie die 14 Tage eines Signals ab „Spaeter“). */
  private stelleZurueck(e: GespeicherterEintrag, bis: string, iso: string): void {
    e.zustand = "spaeter";
    e.faelligAb = bis;
    e.geaendertAt = iso;
    if (!istVorgemerkt(e)) return;
    const neu = Date.parse(bis) + (e.ablaufTage ?? HEUTE_VORMERKEN_ABLAUF_TAGE) * TAG_MS;
    if (!e.ablaufAm || Date.parse(e.ablaufAm) < neu) e.ablaufAm = new Date(neu).toISOString();
  }

  /**
   * „Alle Anrufe auf morgen“ (PM-2027-0124): stellt Anrufe in einem Zug zurueck. Betroffen sind nur
   * die genannten Eintraege der Art „anruf“, die jetzt auf der Liste stehen; Freigaben, Leads und
   * Radar bleiben. Die Ids sind die, die der Nutzer beim Bestaetigen vor sich hatte: Ein Anruf, der
   * waehrenddessen dazukommt, verschwindet nicht ungesehen. Alles oder nichts: laesst sich der neue
   * Stand nicht speichern, bleibt jeder Anruf, wo er war.
   */
  anrufeSpaeter(ids: readonly string[], bis: string): HeuteSammelErgebnis {
    const d = this.lade();
    const jetzt = this.jetzt();
    const iso = new Date(jetzt).toISOString();
    const wiederAb = this.spaeterBis(bis, jetzt);
    const sichtbar = this.zusammen(jetzt).eintraege;
    const gewuenscht = new Set(ids);
    for (const x of sichtbar) if (x.art !== "anruf") gewuenscht.delete(x.id);
    const anrufe = sichtbar.filter((x) => x.art === "anruf" && gewuenscht.has(x.id));
    const offen = new Set(anrufe.map((x) => x.id));
    const nichtMehrOffen = gewuenscht.size - offen.size;
    if (offen.size === 0) return { liste: this.liste(), verschoben: 0, nichtMehrOffen, wiederAb };
    // Je Firma steht nur der staerkste Anlass auf der Liste (waehle). Seine Geschwister gehen mit, sonst
    // rueckte fuer jeden verschobenen Anruf sofort der naechste Anlass derselben Firma nach.
    const firmen = new Set(d.eintraege.filter((e) => offen.has(e.id) && !istVorgemerkt(e)).map((e) => e.companyId));
    const steht = (e: GespeicherterEintrag): boolean => e.zustand === "offen" || (e.zustand === "spaeter" && e.faelligAb != null && Date.parse(e.faelligAb) <= jetzt);
    const betroffen = d.eintraege.filter((e) => offen.has(e.id) || (!istVorgemerkt(e) && firmen.has(e.companyId) && steht(e)));
    // An Ort und Stelle aendern: Ein Abgleich, der gerade laeuft, haelt dieselben Objekte.
    const vorher = betroffen.map(({ zustand, faelligAb, geaendertAt, ablaufAm }) => ({ zustand, faelligAb, geaendertAt, ablaufAm }));
    const erster = anrufe[0]!;
    const davor: Vorher = { eintraege: structuredClone(betroffen) };
    for (const e of betroffen) this.stelleZurueck(e, wiederAb, iso);
    const name = offen.size === 1 ? (erster.person?.name ?? erster.companyName) : `${offen.size} Anrufe`;
    const schritt = this.schrittMerken({ id: erster.id, name, art: "spaeter", anzahl: offen.size, vorher: davor }, jetzt);
    if (!this.schreibe()) {
      betroffen.forEach((e, i) => Object.assign(e, vorher[i]));
      this.schrittStreichen(schritt, jetzt);
      return { liste: this.liste(), verschoben: 0, nichtMehrOffen, wiederAb, fehler: "Die Anrufe ließen sich nicht verschieben, weil AVA den neuen Stand nicht speichern konnte. Alle stehen noch auf der Liste." };
    }
    this.deps.geaendert();
    return { liste: this.liste(), verschoben: offen.size, nichtMehrOffen, wiederAb };
  }

  rueckmeldung(id: string, r: HeuteRueckmeldung): HeuteListe {
    const d = this.lade();
    const jetzt = this.jetzt();
    const iso = new Date(jetzt).toISOString();

    // Entscheidungen (Freigabe, Leads, Radar) lassen sich nur zurueckstellen;
    // erledigt sind sie, wenn dort entschieden wurde, wo sie hingehoeren.
    const entscheidung = this.entscheidungen.find((x) => x.schluessel === id);
    if (entscheidung) {
      if (r.art === "spaeter") {
        const vorher: Vorher = { eintraege: [], entscheidung: d.entscheidungSpaeter[id] ?? null };
        d.entscheidungSpaeter[id] = { bis: this.spaeterBis(r.bis, jetzt), anzahl: entscheidung.anzahl };
        this.schrittMerken({ id, name: entscheidung.titel, art: "spaeter", anzahl: 1, vorher }, jetzt);
        this.schreibe();
        this.deps.geaendert();
      }
      return this.liste();
    }

    const e = d.eintraege.find((x) => x.id === id);
    if (!e) return this.liste();
    // Grund nachgereicht: In der Wisch-Ansicht geht die Karte erst weg, gefragt wird danach. Den
    // Schritt ohne Grund zuruecknehmen, dann wirkt der Grund, als waere er gleich genannt worden.
    if (r.art === "passt_nicht" && r.grund && e.zustand === "verworfen" && !e.ablehnGrund) {
      const ohneGrund = this.schritteHeute(jetzt).filter((s) => s.id === id && s.art === "passt_nicht" && s.vorher).at(-1);
      if (ohneGrund) {
        this.zurueckspielen(ohneGrund);
        this.schrittStreichen(ohneGrund, jetzt);
      }
    }
    const vorher: Vorher = { eintraege: [structuredClone(e)] };
    const merken = (): void => {
      const art: HeuteSchrittArt = r.art === "erledigt" ? (r.ergebnis ?? "erledigt") : r.art;
      this.schrittMerken({ id, name: vorher.eintraege[0]!.person?.name ?? e.companyName, art, anzahl: 1, vorher }, jetzt);
    };
    e.geaendertAt = iso;
    if (r.art === "erledigt" && r.ergebnis === "nicht_erreicht") {
      // Nicht erreicht: am naechsten Werktag noch einmal, der Anlass bleibt derselbe.
      this.stelleZurueck(e, naechsterWerktagAb(new Date(jetzt)).toISOString(), iso);
      e.ergebnis = "nicht_erreicht";
      e.versuche = (e.versuche ?? 0) + 1;
    } else if (r.art === "erledigt") {
      e.zustand = "erledigt";
      e.ergebnis = r.ergebnis ?? null;
      this.deps.signal?.("firma.heute.erledigt", e.companyId);
    } else if (r.art === "spaeter") {
      this.stelleZurueck(e, this.spaeterBis(r.bis, jetzt), iso);
    } else if (r.grund === "person" && e.person) {
      // Falsche Person: bei Anrufen aus Meldungen bleibt der Anlass, beim naechsten Abgleich kommt
      // die naechste Person. Ein vorgemerkter Anruf gilt genau dieser Person: er wird geschlossen.
      const liste = (d.personenAusschluss[e.companyId] ??= []);
      const schluessel = personSchluessel(e.person.name);
      if (!liste.includes(schluessel)) {
        liste.push(schluessel);
        vorher.ausschluss = { companyId: e.companyId, schluessel };
      }
      for (const x of d.eintraege) {
        if (x.companyId !== e.companyId || (x.zustand !== "offen" && x.zustand !== "spaeter")) continue;
        if (x !== e) vorher.eintraege.push(structuredClone(x));
        if (!istVorgemerkt(x)) x.bereit = false;
        else if (x.person && personSchluessel(x.person.name) === schluessel) {
          x.zustand = "verworfen";
          x.ablehnGrund = "person";
          x.geaendertAt = iso;
        }
      }
      merken();
      this.schreibe();
      this.deps.geaendert();
      this.anstossen();
      return this.liste();
    } else {
      e.zustand = "verworfen";
      e.ablehnGrund = r.grund ?? null;
      if (r.grund === "firma" || r.grund === "kontakt") {
        vorher.firmenRuhe = { companyId: e.companyId, bis: d.firmenRuhe[e.companyId] ?? null };
        d.firmenRuhe[e.companyId] = new Date(jetzt + FIRMEN_RUHE_TAGE * TAG_MS).toISOString();
      }
      if (r.grund === "anlass") {
        const schluessel = `${e.companyId}|${e.signalArt}`;
        vorher.artRuhe = { schluessel, bis: d.artRuhe[schluessel] ?? null };
        d.artRuhe[schluessel] = new Date(jetzt + ANLASS_RUHE_TAGE * TAG_MS).toISOString();
      }
      // Nur „Firma passt nicht“ sagt etwas ueber die Firma; die anderen Gruende nicht.
      if (r.grund === "firma") this.deps.signal?.("firma.heute.abgelehnt", e.companyId);
    }
    merken();
    this.schreibe();
    this.deps.geaendert();
    return this.liste();
  }

  /**
   * Anrufe vormerken (Umsetzungskatalog 2026-12-13, B4; Werkzeug heute_vormerken). Je Eingabe ein
   * eigener Eintrag der Art „anruf“ fuer genau eine Person einer Firma, einzeln abhakbar; mehrere
   * Personen derselben Firma ergeben mehrere Eintraege.
   *
   * Gespeichert wird in denselben Zeilen wie jeder Anruf (signalArt „vorgemerkt“, kuenstlicher
   * sourceRef `workflow:<workflowId>:<companyId>:<personId|name>` bzw. `chat:…`), damit Abhaken,
   * Spaeter und „Passt nicht“ wie gewohnt wirken und die Web-App nichts Neues kennen muss.
   *
   * - Je Person und Firma hoechstens ein offener Eintrag: ein erneuter Lauf (auch eines anderen
   *   Workflows) frischt ihn auf, statt einen zweiten anzulegen.
   * - Erledigte oder abgelehnte Eintraege legt derselbe Workflow 90 Tage nicht neu an; im Chat
   *   oeffnet ein ausdrueklicher Wunsch den alten Eintrag wieder.
   * - Firmen, die ruhen (abgelehnt, schon in Kontakt), Firmen mit Statuswarnung und als falsch
   *   abgelehnte Personen werden nicht vorgemerkt; Firmen ausserhalb von „Meine Firmen“ auch nicht.
   * - Der Weg (Durchwahl, Zentrale, Mail, LinkedIn) kommt wie bei jedem Anruf aus den Kontakten;
   *   mitgegebene Wege gehen vor.
   *
   * nurVorschau: nichts speichern, nur sagen, was geschehen wuerde (Trockenlauf eines Workflows).
   */
  async vormerken(eingaben: HeuteVormerkung[], quelle: HeuteVormerkQuelle, opt: { nurVorschau?: boolean } = {}): Promise<HeuteVormerkErgebnis[]> {
    const d = this.lade();
    const jetzt = this.jetzt();
    const iso = new Date(jetzt).toISOString();
    const vorschau = opt.nurVorschau === true;
    const vorher = vorschau ? "" : this.fingerabdruck();
    const alerts = this.deps.alerts();
    // Statuswarnungen direkt aus den Meldungen: Vor dem ersten Abgleich ist die Sperrliste noch leer.
    const status = firmenMitStatuswarnung(alerts, jetzt);
    const namen = bekannteFirmennamen(d.eintraege, alerts);
    const ergebnisse: HeuteVormerkErgebnis[] = [];
    /** Je Ergebnis der Eintrag, den es betrifft (in der Vorschau eine Kopie). */
    const ziele: Array<{ e: GespeicherterEintrag; neu: boolean } | null> = [];
    const vorschauEintraege: GespeicherterEintrag[] = [];
    const ueberspringen = (basis: Pick<HeuteVormerkErgebnis, "companyId" | "companyName" | "person">, grund: string): void => {
      ergebnisse.push({ status: "uebersprungen", ...basis, grund });
      ziele.push(null);
    };

    for (const v of eingaben) {
      const companyId = (v.companyId ?? "").trim();
      const name = sauber(v.personName, 160);
      const personId = sauber(v.personId, 120);
      const rolle = sauber(v.rolle, 160);
      const companyName = sauber(v.companyName, 240) ?? namen.get(companyId) ?? companyId;
      const basis = { companyId, companyName, person: name };
      const anlass = sauber(v.anlass, 400);
      if (!companyId) {
        ueberspringen(basis, "Ohne companyId kann nichts vorgemerkt werden.");
        continue;
      }
      if (!anlass) {
        ueberspringen(basis, "Der Anlass fehlt: ein Satz, warum der Anruf jetzt dran ist.");
        continue;
      }
      const ruhe = d.firmenRuhe[companyId];
      if (ruhe && Date.parse(ruhe) > jetzt) {
        ueberspringen(basis, `Die Firma ruht bis ${tagText(ruhe)}, weil du sie auf der Heute-Liste abgelehnt oder „schon in Kontakt“ gewählt hast.`);
        continue;
      }
      if (status.has(companyId)) {
        ueberspringen(basis, "Zu dieser Firma liegt eine Statuswarnung vor (Insolvenz, Löschung oder Liquidation).");
        continue;
      }
      const artRuhe = d.artRuhe[`${companyId}|${VORGEMERKT}`];
      if (artRuhe && Date.parse(artRuhe) > jetzt) {
        ueberspringen(basis, `Vorgemerkte Anrufe bei dieser Firma ruhen bis ${tagText(artRuhe)} („Anlass uninteressant“).`);
        continue;
      }
      if (name && (d.personenAusschluss[companyId] ?? []).includes(personSchluessel(name))) {
        ueberspringen(basis, "Du hast diese Person bei dieser Firma als falsche Person abgelehnt.");
        continue;
      }

      const kanaele = kanaeleAusVorgabe(v);
      const faelligAb = faelligAbAus(v.faelligAb, jetzt);
      const ablaufTage = Math.min(90, Math.max(1, Math.round(Number(v.ablaufTage ?? HEUTE_VORMERKEN_ABLAUF_TAGE)) || HEUTE_VORMERKEN_ABLAUF_TAGE));
      const ablaufAm = new Date((faelligAb ? Date.parse(faelligAb) : jetzt) + ablaufTage * TAG_MS).toISOString();
      const vormerkung: Vormerkung = { personId, name, rolle, kanaele, quelle };
      const quellen = quellenFuer(quelle, v.quelleUrl);
      const einordnung = quelle.art === "workflow" ? `Vorgemerkt vom Workflow „${quelle.workflowName}“.` : "Im Chat vorgemerkt.";
      const sourceRef = `${quelle.art === "workflow" ? `workflow:${quelle.workflowId}` : "chat"}:${companyId}:${personId ?? (name ? personSchluessel(name) : "firma")}`;
      const alle = [...d.eintraege, ...vorschauEintraege];

      // 1. Schon ein offener Eintrag fuer diese Person bei dieser Firma (gleich aus welcher Quelle): auffrischen.
      const offen = alle.find(
        (x) =>
          istVorgemerkt(x) &&
          x.companyId === companyId &&
          (x.zustand === "offen" || x.zustand === "spaeter") &&
          gleichePerson({ personId: x.vormerkung?.personId ?? (x.vormerkung?.name ? x.person?.personId : null) ?? null, name: x.vormerkung?.name ?? null }, { personId, name }),
      );
      if (offen) {
        const e = vorschau ? structuredClone(offen) : offen;
        e.grund = anlass;
        e.einordnung = einordnung;
        e.quellen = quellen;
        e.companyName = sauber(v.companyName, 240) ?? (e.companyName && e.companyName !== companyId ? e.companyName : companyName);
        e.vormerkung = {
          personId: personId ?? e.vormerkung?.personId ?? null,
          name: name ?? e.vormerkung?.name ?? null,
          rolle: rolle ?? e.vormerkung?.rolle ?? null,
          kanaele: kanaeleMischen(kanaele, e.vormerkung?.kanaele ?? []),
          quelle,
        };
        e.signalAm = iso;
        // Hat der Nutzer den Eintrag selbst verschoben, bleibt es bei seinem Tag.
        if (faelligAb && e.zustand === "offen") {
          e.zustand = "spaeter";
          e.faelligAb = faelligAb;
        }
        e.ablaufTage = ablaufTage;
        if (!e.ablaufAm || Date.parse(e.ablaufAm) < Date.parse(ablaufAm)) e.ablaufAm = ablaufAm;
        e.angereichertAt = null;
        e.geaendertAt = iso;
        ergebnisse.push({ status: "aufgefrischt", ...basis, companyName: e.companyName, id: e.id, faelligAb: e.zustand === "spaeter" ? e.faelligAb : null, ablaufAm: e.ablaufAm });
        ziele.push({ e, neu: false });
        continue;
      }

      // 2. Dieselbe Quelle hat diesen Eintrag schon gehabt und er ist erledigt oder abgelehnt:
      //    ein Workflow legt ihn 90 Tage nicht neu an (wie „Firma passt nicht“).
      const frueher = alle.find((x) => x.sourceRef === sourceRef);
      const abgeschlossen = frueher && (frueher.zustand === "erledigt" || frueher.zustand === "verworfen");
      if (frueher && abgeschlossen && quelle.art === "workflow" && jetzt - Date.parse(frueher.geaendertAt) < HEUTE_VORMERKEN_SPERRE_TAGE * TAG_MS) {
        ueberspringen(
          basis,
          frueher.zustand === "erledigt"
            ? `Am ${tagText(frueher.geaendertAt)} schon erledigt; dieser Workflow setzt den Anruf erst nach ${HEUTE_VORMERKEN_SPERRE_TAGE} Tagen wieder auf die Liste.`
            : `Am ${tagText(frueher.geaendertAt)} als unpassend abgelehnt; dieser Workflow setzt den Anruf erst nach ${HEUTE_VORMERKEN_SPERRE_TAGE} Tagen wieder auf die Liste.`,
        );
        continue;
      }

      // 3. Neu anlegen oder den alten Eintrag derselben Quelle wieder oeffnen.
      const eintrag: GespeicherterEintrag = {
        id: frueher?.id ?? createHash("sha1").update(sourceRef).digest("hex").slice(0, 16),
        sourceRef,
        alertId: "",
        companyId,
        companyName,
        signalArt: VORGEMERKT,
        signalAm: iso,
        grund: anlass,
        einordnung,
        quellen,
        staerke: 0,
        bereit: false,
        angereichertAt: null,
        person: name ? { personId, name, rolle } : null,
        kanal: { art: "keiner", wert: null },
        weitereKanaele: [],
        relevanz: frueher?.relevanz ?? null,
        zustand: faelligAb ? "spaeter" : "offen",
        faelligAb,
        ablehnGrund: null,
        vormerkung,
        ablaufAm,
        ablaufTage,
        erstelltAt: iso,
        geaendertAt: iso,
      };
      let ziel: GespeicherterEintrag;
      if (vorschau) {
        ziel = eintrag;
        vorschauEintraege.push(eintrag);
      } else if (frueher) {
        // Alter Eintrag derselben Quelle (aelter als die Sperre, entfallen, oder im Chat gewuenscht):
        // dieselbe Id, frischer Inhalt; Ergebnis und Versuche des alten Anrufs gelten nicht mehr.
        const platz = d.eintraege.indexOf(frueher);
        if (platz >= 0) d.eintraege[platz] = eintrag;
        else d.eintraege.push(eintrag);
        ziel = eintrag;
      } else {
        d.eintraege.push(eintrag);
        ziel = eintrag;
      }
      ergebnisse.push({ status: frueher ? "wieder_offen" : "angelegt", ...basis, id: eintrag.id, faelligAb, ablaufAm });
      ziele.push({ e: ziel, neu: !frueher });
    }

    // Sofort anreichern (Kontakte je Firma einmal), damit der Eintrag gleich mit Weg erscheint.
    // Nicht abrufbar: Mit mitgegebenen Wegen erscheint er trotzdem, der naechste Abgleich ergaenzt.
    if (!vorschau && ziele.some(Boolean)) this.schreibe();
    const firmen = [...new Set(ziele.filter((z): z is { e: GespeicherterEintrag; neu: boolean } => z !== null).map((z) => z.e.companyId))];
    const relevanz = firmen.length > 0 ? await this.deps.relevanz(firmen).catch(() => new Map<string, number>()) : new Map<string, number>();
    for (const companyId of firmen) {
      const [k, personen] = await Promise.all([this.deps.kontakte(companyId).catch(() => null), this.angabenLesen(companyId, true)]);
      const ausschluss = new Set(d.personenAusschluss[companyId] ?? []);
      ziele.forEach((z, i) => {
        if (!z || z.e.companyId !== companyId) return;
        const r = ergebnisse[i]!;
        if (k === "nicht_im_bestand" && !z.neu && bleibtOhneFirma(z.e)) {
          // Der Eintrag traegt Person, Wege und Anlass schon selbst: aufgefrischt, auch ohne Kontakte der Firma.
          z.e.angereichertAt = iso;
          z.e.firma ??= null;
        } else if (k === "nicht_im_bestand") {
          // Nur Firmen aus „Meine Firmen“: Neue Eintraege fallen weg, vorhandene entfallen wie bei Meldungen.
          if (!vorschau) {
            if (z.neu) d.eintraege = d.eintraege.filter((x) => x !== z.e);
            else {
              z.e.zustand = "entfallen";
              z.e.geaendertAt = iso;
            }
          }
          ergebnisse[i] = { status: "uebersprungen", companyId: r.companyId, companyName: r.companyName, person: r.person, grund: "Die Firma steht nicht in „Meine Firmen“. Vormerken lassen sich nur Firmen aus deiner Liste; nimm sie vorher auf (z. B. Import aus dem Radar)." };
          ziele[i] = null;
          return;
        }
        if (k && k !== "nicht_im_bestand") {
          anreichernVorgemerkt(z.e, k, ausschluss, relevanz.get(companyId) ?? z.e.relevanz, jetzt);
          angabenSetzen(z.e, personen);
        } else if (z.e.vormerkung && z.e.vormerkung.kanaele.length > 0 && !z.e.bereit) {
          const [erster, ...rest] = z.e.vormerkung.kanaele;
          z.e.kanal = erster!;
          z.e.weitereKanaele = rest.filter((x) => x.art === "mail" || x.art === "linkedin");
          z.e.bereit = true;
        }
        if (z.e.bereit) {
          ergebnisse[i] = { ...r, person: z.e.person?.name ?? r.person, kanal: z.e.kanal };
        }
      });
    }
    if (!vorschau) {
      this.schreibe();
      this.uebergaben.merke(quelle, ergebnisse);
      if (this.fingerabdruck() !== vorher) this.deps.geaendert();
    }
    return ergebnisse;
  }

  /**
   * Verlauf der Uebergaben in einem Zeitraum (PM-2026-0097), neueste zuerst: was wurde wann von
   * welchem Lauf auf die Liste gesetzt, aufgefrischt oder ausgelassen, und wie steht es heute darum?
   * Seit Bestehen des Protokolls daraus, davor aus den gespeicherten Workflow-Laeufen.
   */
  verlauf(vonMs: number, bisMs: number): HeuteVerlauf {
    const d = this.lade();
    const jetzt = this.jetzt();
    const protokollSeit = Date.parse(this.uebergaben.seit());
    const ausLaeufen = vonMs < protokollSeit && this.deps.laeufe ? uebergabenAusLaeufen(this.deps.laeufe(vonMs)).filter((z) => Date.parse(z.am) < protokollSeit) : [];
    const sichtbar = new Set(this.zusammen(jetzt).eintraege.map((e) => e.id));
    const jeId = new Map(d.eintraege.map((e) => [e.id, e]));
    const zeilen = [...ausLaeufen, ...this.uebergaben.zeilen()]
      .filter((z) => Date.parse(z.am) >= vonMs && Date.parse(z.am) <= bisMs)
      .sort((a, b) => Date.parse(b.am) - Date.parse(a.am))
      .map((z) => ({ ...z, ...heutigerStand(z, z.eintragId ? jeId.get(z.eintragId) : undefined, sichtbar, jetzt) }));
    return { von: new Date(vonMs).toISOString(), bis: new Date(bisMs).toISOString(), zeilen };
  }

  /**
   * Alle offenen Eintraege dieser Firmen so speichern, dass sie ohne die Firma auskommen: Person,
   * Wege, Anlass und Angaben stehen danach am Eintrag (PM-2026-0093). Gerufen, bevor ein Workflow
   * eine Firma ruhen laesst oder aus „Meine Firmen“ nimmt. `gesichert: false` = die Kontakte waren
   * gerade nicht abrufbar und am Eintrag steht noch kein Weg; dann bleibt die Firma besser, wo sie ist.
   */
  async festhalten(companyIds: string[]): Promise<Map<string, { eintraege: number; gesichert: boolean }>> {
    const d = this.lade();
    const jetzt = this.jetzt();
    const out = new Map<string, { eintraege: number; gesichert: boolean }>();
    for (const companyId of new Set(companyIds)) {
      const eintraege = d.eintraege.filter((e) => e.companyId === companyId && (e.zustand === "offen" || e.zustand === "spaeter") && nochGueltig(e, jetzt));
      if (eintraege.length === 0) {
        out.set(companyId, { eintraege: 0, gesichert: true });
        continue;
      }
      const [k, personen] = await Promise.all([this.deps.kontakte(companyId).catch(() => null), this.angabenLesen(companyId, true)]);
      const ausschluss = new Set(d.personenAusschluss[companyId] ?? []);
      for (const e of eintraege) {
        if (istVorgemerkt(e) && k && k !== "nicht_im_bestand") anreichernVorgemerkt(e, k, ausschluss, e.relevanz, jetzt);
        angabenSetzen(e, personen);
        if (!e.bereit) continue;
        const wege = [e.kanal, ...e.weitereKanaele].filter((w) => w.art !== "keiner" && !!w.wert);
        if (e.vormerkung) e.vormerkung = { ...e.vormerkung, rolle: e.vormerkung.rolle ?? e.person?.rolle ?? null, kanaele: wege };
        e.festgehaltenAm = new Date(jetzt).toISOString();
      }
      out.set(companyId, { eintraege: eintraege.length, gesichert: eintraege.every((e) => e.bereit) });
    }
    this.schreibe();
    return out;
  }

  /**
   * Die Kontakte einer Firma haben sich geaendert (Kontaktstufe fertig, Person gezielt recherchiert,
   * Profil gespeichert, Dubletten zusammengefuehrt): ihre Eintraege beim naechsten Abgleich neu lesen.
   */
  kontakteGeaendert(companyId: string): boolean {
    const betroffen = this.lade().eintraege.filter((e) => e.companyId === companyId && (e.zustand === "offen" || e.zustand === "spaeter"));
    if (betroffen.length === 0) return false;
    for (const e of betroffen) e.angereichertAt = null;
    this.anstossen();
    return true;
  }

  /** Der Anlass hat sich als falsch erwiesen (Lesefehler am Registerblatt): offene Eintraege dazu entfernen. Bearbeitetes bleibt im Verlauf. */
  zurueckziehen(sourceRefs: Iterable<string>): number {
    const refs = new Set(sourceRefs);
    const d = this.lade();
    const bleibt = d.eintraege.filter((e) => !refs.has(e.sourceRef) || (e.zustand !== "offen" && e.zustand !== "spaeter"));
    const weg = d.eintraege.length - bleibt.length;
    if (weg === 0) return 0;
    d.eintraege = bleibt;
    this.schreibe();
    this.deps.geaendert();
    return weg;
  }

  /** Im Minutentakt: Fehlt einem offenen Eintrag noch ein Weg und ist das Nachsehen dran, abgleichen. */
  nachsehenPruefen(): boolean {
    if (this.lauf || this.deps.erlaubt?.() === false || !this.einstellung().an) return false;
    const jetzt = this.jetzt();
    const dran = this.lade().eintraege.some((e) => e.zustand === "offen" && e.bereit && !!e.angereichertAt && nochGueltig(e, jetzt) && auffrischenNach(e, jetzt) < ANREICHERUNG_ALT_MS && jetzt - Date.parse(e.angereichertAt) > auffrischenNach(e, jetzt));
    if (dran) this.anstossen();
    return dran;
  }

  /**
   * Im Minutentakt: Ist ein zurueckgestellter Eintrag seit der letzten Pruefung wieder dran, das
   * offene Fenster und die App melden. Sonst erschiene er erst beim naechsten Ereignis.
   */
  faelligPruefen(): boolean {
    const bis = this.jetzt();
    const von = this.faelligGeprueft;
    this.faelligGeprueft = bis;
    const d = this.lade();
    const dran = (iso: string | null | undefined): boolean => !!iso && Date.parse(iso) > von && Date.parse(iso) <= bis;
    const neu = d.eintraege.some((e) => e.zustand === "spaeter" && dran(e.faelligAb)) || Object.values(d.entscheidungSpaeter).some((x) => dran(x.bis));
    if (neu) this.deps.geaendert();
    return neu;
  }

  /** Ist die Art „vorgemerkt“ in der Einstellung ausgeblendet? (Hinweis fuer das Werkzeug.) */
  vorgemerktAusgeblendet(): boolean {
    const e = this.einstellung();
    return this.deps.erlaubt?.() === false || !e.an || !e.arten.vorgemerkt;
  }

  /** Was AVA gerade selbst tut: Ablaeufe, die gleich starten, laufen oder eben fertig wurden. */
  ablaeufe(): HeuteAblaeufe {
    if (this.deps.erlaubt?.() === false || !this.einstellung().an) return HEUTE_ABLAEUFE_LEER;
    try {
      return this.deps.ablaeufe?.() ?? HEUTE_ABLAEUFE_LEER;
    } catch (err) {
      this.deps.log?.(`Ablaeufe nicht lesbar: ${err instanceof Error ? err.message : String(err)}`);
      return HEUTE_ABLAEUFE_LEER;
    }
  }

  /** Einstellung oder Organisations-Vorgabe hat sich geaendert: Fenster neu zeichnen lassen. */
  einstellungGeaendert(): void {
    this.deps.geaendert();
  }

  /**
   * Morgentext (H7): einmal je Werktag, fruehestens zur gewaehlten Uhrzeit und hoechstens
   * vier Stunden danach (wer AVA erst am Nachmittag startet, bekommt kein „Guten Morgen“).
   * Steht nichts auf der Liste, geht keine Nachricht raus. Wird im Minutentakt gerufen.
   */
  async morgentextPruefen(): Promise<"gesendet" | "leer" | "nichts"> {
    const e = this.einstellung();
    const kanal = this.deps.morgentext;
    if (!kanal || this.deps.erlaubt?.() === false || !e.an || !e.telegram.an || !this.deps.angemeldet() || !kanal.bereit()) return "nichts";
    const jetzt = new Date(this.jetzt());
    const tag = jetzt.getDay();
    if (tag === 0 || tag === 6) return "nichts";
    const ab = uhrzeitMinuten(e.telegram.uhrzeit) ?? 450;
    const minuten = jetzt.getHours() * 60 + jetzt.getMinutes();
    if (minuten < ab || minuten > ab + 240) return "nichts";
    const heute = kalendertag(jetzt.getTime());
    const d = this.lade();
    if (d.morgentextAm === heute) return "nichts";
    // Vor dem Versand als erledigt vermerken: Ein Fehlschlag soll nicht jede Minute neu senden.
    d.morgentextAm = heute;
    this.schreibe();
    this.anstossen({ entscheidungen: true });
    await this.fertig();
    const text = morgentext(this.liste());
    if (!text) return "leer";
    try {
      await kanal.senden(text);
      return "gesendet";
    } catch (err) {
      this.deps.log?.(`[heute] Morgentext nicht gesendet: ${err instanceof Error ? err.message : String(err)}`);
      return "nichts";
    }
  }
}

function entscheidungFuerOberflaeche(x: HeuteEntscheidung): HeuteEintrag {
  return {
    id: x.schluessel,
    art: x.art,
    ziel: x.ziel,
    anzahl: x.anzahl,
    companyId: "",
    companyName: "",
    person: null,
    kanal: { art: "keiner", wert: null },
    weitereKanaele: [],
    grund: x.titel,
    einordnung: x.text,
    signalArt: x.art === "freigabe" ? "workflow" : x.art === "radar" ? "radar-match" : "linkedin-signal",
    signalAm: x.seit,
    quellen: [],
    alertId: "",
    rang: ENTSCHEIDUNG_RANG[x.art],
  };
}

// ---- Vorgemerkte Anrufe (B4) --------------------------------------------------

/** Text aus Werkzeug oder Workflow: Leerraum zusammenziehen, leer heisst nicht angegeben. */
function sauber(v: unknown, max: number): string | null {
  if (typeof v === "number" && Number.isFinite(v)) v = String(v);
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

const tagText = (iso: string): string => new Date(iso).toLocaleDateString("de-DE", { day: "numeric", month: "numeric", year: "numeric" });

/** Mitgegebene Wege pruefen: LinkedIn nur als Profiladresse, Mail nur als Adresse, Telefon mit genug Ziffern. */
function kanaeleAusVorgabe(v: Pick<HeuteVormerkung, "telefon" | "email" | "linkedin">): HeuteKanal[] {
  const out: HeuteKanal[] = [];
  const tel = sauber(v.telefon, 60);
  if (tel && tel.replace(/\D/g, "").length >= 6) out.push({ art: "durchwahl", wert: tel });
  const mail = sauber(v.email, 200);
  if (mail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) out.push({ art: "mail", wert: mail });
  const li = sauber(v.linkedin, 400);
  if (li && /(^|\.|\/\/)linkedin\.com\//i.test(li)) out.push({ art: "linkedin", wert: /^https?:\/\//i.test(li) ? li : `https://${li.replace(/^\/+/, "")}` });
  return out;
}

/** Neue Wege gehen vor alten derselben Art; alte anderer Art bleiben. */
function kanaeleMischen(neu: HeuteKanal[], alt: HeuteKanal[]): HeuteKanal[] {
  const arten = new Set(neu.map((k) => k.art));
  return [...neu, ...alt.filter((k) => !arten.has(k.art))];
}

/** Faelligkeit: JJJJ-MM-TT (ab 00:00 Uhr Ortszeit) oder ISO; Vergangenes heisst „sofort“, hoechstens 180 Tage voraus. */
function faelligAbAus(v: unknown, jetzt: number): string | null {
  const s = sauber(v, 40);
  if (!s) return null;
  const tag = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const t = tag ? new Date(Number(tag[1]), Number(tag[2]) - 1, Number(tag[3]), 0, 0, 0).getTime() : Date.parse(s);
  if (!Number.isFinite(t) || t <= jetzt) return null;
  return new Date(Math.min(t, jetzt + 180 * TAG_MS)).toISOString();
}

/** Quelle: die Fundstelle (falls mitgegeben) und der Lauf des Workflows, der vorgemerkt hat. */
function quellenFuer(quelle: HeuteVormerkQuelle, quelleUrl: unknown): Array<{ url: string; titel: string }> {
  const out: Array<{ url: string; titel: string }> = [];
  const url = sauber(quelleUrl, 1000);
  if (url && /^https?:\/\//i.test(url)) out.push({ url, titel: "Fundstelle" });
  if (quelle.art === "workflow") {
    out.push({ url: `/workflows/${encodeURIComponent(quelle.workflowId)}?lauf=${encodeURIComponent(quelle.executionId)}`, titel: `Workflow „${quelle.workflowName}“` });
  }
  return out;
}

/** Firmennamen, die AVA schon kennt (Eintraege, Meldungen), falls der Aufruf keinen mitgibt. */
/** Firmen aus Statusmeldungen, einzeln oder in einer Sammelmeldung. */
function firmenMitStatuswarnung(alerts: Alert[], jetzt: number): Set<string> {
  const frisch = alerts.filter((a) => a.kind === "status" && jetzt - Date.parse(a.createdAt) < STATUS_SPERRE_TAGE * TAG_MS);
  return new Set(frisch.flatMap((a) => [a.companyId, ...(a.firmen ?? [])]).filter(Boolean));
}

function bekannteFirmennamen(eintraege: GespeicherterEintrag[], alerts: Alert[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of alerts) if (a.companyId && a.companyName && a.companyName !== a.companyId) m.set(a.companyId, a.companyName);
  for (const e of eintraege) if (e.companyName && e.companyName !== e.companyId) m.set(e.companyId, e.companyName);
  return m;
}

/** Person und Weg eines vorgemerkten Anrufs aus den Kontakten der Firma bestimmen. */
function anreichernVorgemerkt(e: GespeicherterEintrag, k: KontakteFuerHeute, ausschluss: ReadonlySet<string>, relevanz: number | null, jetzt: number): void {
  const v = e.vormerkung ?? { personId: e.person?.personId ?? null, name: e.person?.name ?? null, rolle: e.person?.rolle ?? null, kanaele: [] };
  const w = wegFuerVorgemerkt(v, k, ausschluss);
  e.person = w.person;
  e.kanal = w.kanal;
  e.weitereKanaele = w.weitereKanaele;
  e.firma = w.firma;
  e.vielleicht = w.vielleicht;
  e.ohneZiel = false;
  e.relevanz = relevanz;
  e.bereit = true;
  e.angereichertAt = new Date(jetzt).toISOString();
}

/** Angaben zur Person setzen; nicht abrufbar oder (bei festgehaltenen) nicht mehr gefunden = das Gespeicherte bleibt. */
function angabenSetzen(e: GespeicherterEintrag, personen: PersonMitAngaben[] | null): void {
  const neu = e.person && personen ? angabenFuer(e.person.name, personen) : null;
  if (neu || (personen && !e.festgehaltenAm)) e.angaben = neu;
  else e.angaben ??= null;
}

/**
 * Vorgemerkte Anrufe mit gespeichertem Weg ueberleben, dass die Firma ruht oder aus „Meine Firmen“
 * genommen wurde: Der Nutzer wollte genau diese Person anrufen, und alles Noetige steht am Eintrag.
 */
const bleibtOhneFirma = (e: GespeicherterEintrag): boolean => !!e.festgehaltenAm || (istVorgemerkt(e) && e.bereit && e.kanal.art !== "keiner");

const ERGEBNIS_TEXT: Record<string, string> = { erreicht: "erreicht", termin: "Termin vereinbart" };
const GRUND_TEXT: Record<string, string> = { person: "falsche Person", firma: "Firma passt nicht", anlass: "Anlass uninteressant", kontakt: "schon in Kontakt" };

/** Wie es heute um eine Uebergabe steht, als Zustand und als Satz. */
function heutigerStand(z: HeuteUebergabe, e: GespeicherterEintrag | undefined, sichtbar: ReadonlySet<string>, jetzt: number): { heute: HeuteVerlaufZustand; heuteText: string } {
  if (z.status === "uebersprungen") return { heute: "keiner", heuteText: "nicht auf die Liste gesetzt" };
  if (!e) return { heute: "unbekannt", heuteText: "nicht mehr gespeichert" };
  const am = tagText(e.geaendertAt);
  if (e.zustand === "erledigt") return { heute: "erledigt", heuteText: `erledigt am ${am}${e.ergebnis && ERGEBNIS_TEXT[e.ergebnis] ? ` (${ERGEBNIS_TEXT[e.ergebnis]})` : ""}` };
  if (e.zustand === "verworfen") return { heute: "verworfen", heuteText: `abgelehnt am ${am}${e.ablehnGrund && GRUND_TEXT[e.ablehnGrund] ? ` (${GRUND_TEXT[e.ablehnGrund]})` : ""}` };
  if (e.zustand === "entfallen") return { heute: "entfallen", heuteText: `entfallen am ${am}, weil die Firma nicht mehr in „Meine Firmen“ stand` };
  if (sichtbar.has(e.id)) return { heute: "offen", heuteText: "steht auf der Liste" };
  if (!nochGueltig(e, jetzt)) return { heute: "abgelaufen", heuteText: `unbearbeitet abgelaufen${e.ablaufAm ? ` am ${tagText(e.ablaufAm)}` : ""}` };
  if (e.zustand === "spaeter" && e.faelligAb && Date.parse(e.faelligAb) > jetzt) {
    return { heute: "spaeter", heuteText: `${e.ergebnis === "nicht_erreicht" ? "nicht erreicht, " : ""}wieder auf der Liste ${terminText(new Date(e.faelligAb), new Date(jetzt))}` };
  }
  return { heute: "ausgeblendet", heuteText: "gespeichert, aber gerade ausgeblendet (Firma ruht auf der Liste, Statuswarnung oder Einstellung)" };
}

function fuerOberflaeche(e: GespeicherterEintrag, rangWert: number): HeuteEintrag {
  return {
    id: e.id,
    art: "anruf",
    companyId: e.companyId,
    companyName: e.companyName,
    person: e.person,
    angaben: e.angaben ?? null,
    kanal: e.kanal,
    weitereKanaele: e.weitereKanaele,
    firma: e.firma ?? null,
    ...(e.vielleicht?.length ? { vielleicht: e.vielleicht } : {}),
    grund: e.grund,
    einordnung: e.einordnung,
    signalArt: e.signalArt,
    signalAm: e.signalAm,
    quellen: e.quellen,
    alertId: e.alertId,
    rang: rangWert,
  };
}

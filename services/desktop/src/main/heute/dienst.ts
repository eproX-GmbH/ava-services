// Heute-Liste: Dienst im Hauptprozess (docs/PLAN_DASHBOARD.md §3.1, §3.4, §3.5).
//
// Gleicht die Meldungen mit dem eigenen Speicher ab, reichert neue Anlaesse mit
// Kontakten und Relevanz an und liefert die hoechstens fuenf Eintraege, die
// jetzt dran sind. Kein Modellaufruf: Der Satz zum Anlass ist die Ueberschrift
// der Meldung, die der Heartbeat bereits beurteilt und formuliert hat.
//
// Speicher: `userData/heute/eintraege.json`, klein (ein paar hundert Eintraege
// im Jahr), atomar geschrieben wie der Meldungen-Speicher. Enthaelt
// Personenbezug und liegt deshalb im Kontobereich, der bei Zuruecksetzen und
// Konto-Loeschung mit entfernt wird.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Alert } from "../../shared/types";
import { HEUTE_ABLAEUFE_LEER, HEUTE_EINSTELLUNGEN_STANDARD, HEUTE_HOECHSTENS, HEUTE_TAGE, type HeuteAblaeufe, type HeuteArt, type HeuteEinstellungen, type HeuteEintrag, type HeuteListe, type HeuteRueckmeldung } from "../../shared/heute-types";
import { uhrzeitMinuten } from "./eingabe";
import { morgentext } from "./text";
import { ANRUF_ARTEN, bezugAusText, personSchluessel, personUndWeg, staerke, waehle, wirksamAb, type GespeicherterEintrag, type KontakteFuerHeute } from "./auswahl";

const TAG_MS = 86_400_000;
/** Aelter als das gilt der Abgleich als veraltet; die naechste Abfrage stoesst ihn an. */
const ABGLEICH_ALT_MS = 10 * 60_000;
/** Kontakte und Relevanz eines offenen Eintrags werden einmal am Tag aufgefrischt. */
const ANREICHERUNG_ALT_MS = TAG_MS;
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
  art: Exclude<HeuteArt, "anruf">;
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
      const n = Number(roh.hoechstens);
      this.cache = {
        an: roh.an !== false,
        startansicht: roh.startansicht !== false,
        hoechstens: Number.isFinite(n) ? Math.min(HEUTE_HOECHSTENS, Math.max(1, Math.round(n))) : std.hoechstens,
        arten: { anruf: roh.arten?.anruf !== false, freigabe: roh.arten?.freigabe !== false, lead: roh.arten?.lead !== false, radar: roh.arten?.radar !== false },
        telegram: { an: roh.telegram?.an === true, uhrzeit: uhrzeitMinuten(roh.telegram?.uhrzeit) !== null ? String(roh.telegram!.uhrzeit).trim() : std.telegram.uhrzeit },
      };
    } catch {
      this.cache = { ...std, arten: { ...std.arten }, telegram: { ...std.telegram } };
    }
    return this.cache;
  }

  set(patch: { an?: boolean; startansicht?: boolean; hoechstens?: number; arten?: Partial<Record<HeuteArt, boolean>>; telegram?: { an?: boolean; uhrzeit?: string } }): HeuteEinstellungen {
    const alt = this.get();
    const n = Number(patch.hoechstens);
    const next: HeuteEinstellungen = {
      an: patch.an ?? alt.an,
      startansicht: patch.startansicht ?? alt.startansicht,
      hoechstens: patch.hoechstens !== undefined && Number.isFinite(n) ? Math.min(HEUTE_HOECHSTENS, Math.max(1, Math.round(n))) : alt.hoechstens,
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
  stand: string | null;
}

export interface HeuteDeps {
  dir: string;
  /** Sichtbare Meldungen (nicht verworfen), wie `AlertsStore.list()`. */
  alerts: () => Alert[];
  /** Kontakte einer Firma; "nicht_im_bestand" = Firma gehoert nicht (mehr) zu den eigenen; null = gerade nicht abrufbar. */
  kontakte: (companyId: string) => Promise<KontakteFuerHeute | "nicht_im_bestand" | null>;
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

  constructor(private readonly deps: HeuteDeps) {
    this.path = join(deps.dir, "eintraege.json");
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

  private schreibe(): void {
    if (!this.daten) return;
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.daten), "utf8");
      renameSync(tmp, this.path);
    } catch (err) {
      this.deps.log?.(`[heute] Speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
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

  private gesperrteArt(jetzt: number): Set<string> {
    return new Set(Object.entries(this.lade().artRuhe).filter(([, bis]) => Date.parse(bis) > jetzt).map(([k]) => k));
  }

  /** Anrufe und wartende Entscheidungen zusammen, nach Rang, mit der Obergrenze des Nutzers. */
  private zusammen(jetzt: number): { eintraege: HeuteEintrag[]; wartend: number } {
    const e = this.einstellung();
    if (this.deps.erlaubt?.() === false || !e.an) return { eintraege: [], wartend: 0 };
    const d = this.lade();
    const anrufe = e.arten.anruf ? waehle(d.eintraege, jetzt, this.gesperrt(jetzt), this.gesperrteArt(jetzt)).oben.map((x) => fuerOberflaeche(x, x.rangWert)) : [];
    const entscheidungen = this.entscheidungen
      .filter((x) => e.arten[x.art] && x.anzahl > 0)
      .filter((x) => {
        // Zurueckgestellt bis zum Termin, ausser es sind inzwischen mehr geworden.
        const sp = d.entscheidungSpaeter[x.schluessel];
        return !sp || Date.parse(sp.bis) <= jetzt || x.anzahl > sp.anzahl;
      })
      .map(entscheidungFuerOberflaeche);
    const alle = [...anrufe, ...entscheidungen].sort((a, b) => b.rang - a.rang);
    return { eintraege: alle.slice(0, e.hoechstens), wartend: alle.length };
  }

  /** Die Liste, wie sie jetzt gilt. Stoesst einen Abgleich an, wenn der letzte alt ist. */
  liste(): HeuteListe {
    const d = this.lade();
    const jetzt = this.jetzt();
    // Nach jedem Start einmal abgleichen, auch wenn der gespeicherte Stand frisch ist:
    // Sonst fehlten die wartenden Entscheidungen bis zum naechsten Ereignis (Befund aus
    // der Probe in der echten App: 15 heisse Radar-Treffer, kein Eintrag).
    if (!this.abgeglichen || !d.stand || jetzt - Date.parse(d.stand) > ABGLEICH_ALT_MS) this.anstossen();
    return { ...this.zusammen(jetzt), stand: d.stand, startansicht: this.einstellung().startansicht };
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
    return JSON.stringify([wartend, eintraege.map((e) => [e.id, e.person?.name ?? null, e.kanal.art, e.kanal.wert, e.anzahl ?? null, e.grund])]);
  }

  async abgleichen(): Promise<void> {
    if (!this.deps.angemeldet()) return;
    const d = this.lade();
    const jetzt = this.jetzt();
    const vorher = this.fingerabdruck();
    const alerts = this.deps.alerts();
    const jeRef = new Map(alerts.map((a) => [a.sourceRef, a]));

    // Firmen mit frischer Statuswarnung werden nie als Anruf empfohlen.
    this.statusGesperrt = new Set(alerts.filter((a) => a.kind === "status" && a.companyId && jetzt - Date.parse(a.createdAt) < STATUS_SPERRE_TAGE * TAG_MS).map((a) => a.companyId));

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
        jetzt - wirksamAb(e) <= HEUTE_TAGE * TAG_MS &&
        (!e.bereit || !e.angereichertAt || jetzt - Date.parse(e.angereichertAt) > ANREICHERUNG_ALT_MS),
    );
    // Neueste Signale zuerst, damit ein frischer Anlass nicht hinter alten wartet.
    offen.sort((a, b) => Date.parse(b.signalAm) - Date.parse(a.signalAm));
    const alleFirmen = [...new Set(offen.map((e) => e.companyId))];
    const firmen = alleFirmen.slice(0, FIRMEN_JE_LAUF);
    let fortschritt = false;
    if (firmen.length > 0) {
      const relevanz = await this.deps.relevanz(firmen).catch(() => new Map<string, number>());
      for (const companyId of firmen) {
        const k = await this.deps.kontakte(companyId).catch(() => null);
        const eintraege = offen.filter((e) => e.companyId === companyId);
        if (k === "nicht_im_bestand") {
          for (const e of eintraege) {
            e.zustand = "entfallen";
            e.geaendertAt = new Date(jetzt).toISOString();
          }
          fortschritt = true;
          continue;
        }
        if (!k) continue; // gerade nicht abrufbar: beim naechsten Abgleich erneut
        const ausschluss = new Set(d.personenAusschluss[companyId] ?? []);
        for (const e of eintraege) {
          const a = jeRef.get(e.sourceRef);
          const bezug = a?.bezug ?? bezugAusText(`${e.grund} ${e.einordnung}`, k);
          const w = personUndWeg(bezug, k, ausschluss);
          e.person = w.person;
          e.kanal = w.kanal;
          e.weitereKanaele = w.weitereKanaele;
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
    d.eintraege = d.eintraege.filter((e) => jetzt - Date.parse(e.erstelltAt) < AUFBEWAHREN_TAGE * TAG_MS);
    for (const [companyId, bis] of Object.entries(d.firmenRuhe)) if (Date.parse(bis) <= jetzt) delete d.firmenRuhe[companyId];
    for (const [k, bis] of Object.entries(d.artRuhe)) if (Date.parse(bis) <= jetzt) delete d.artRuhe[k];
    d.stand = new Date(jetzt).toISOString();
    this.abgeglichen = true;
    this.schreibe();
    if (this.fingerabdruck() !== vorher) this.deps.geaendert();
    // Blieben Firmen wegen der Obergrenze je Lauf uebrig, gleich weitermachen; aber nur,
    // wenn dieser Lauf etwas geschafft hat (sonst Dauerschleife bei einem Gateway-Ausfall).
    if (fortschritt && alleFirmen.length > firmen.length) this.nochmal = true;
  }

  rueckmeldung(id: string, r: HeuteRueckmeldung): HeuteListe {
    const d = this.lade();
    const jetzt = this.jetzt();
    const iso = new Date(jetzt).toISOString();
    // Unlesbares oder vergangenes Datum heisst „morgen“; mehr als 60 Tage gibt es nicht.
    const spaeterBis = (bis: string): string => {
      const t = Date.parse(bis);
      return new Date(Number.isFinite(t) && t > jetzt ? Math.min(t, jetzt + 60 * TAG_MS) : jetzt + TAG_MS).toISOString();
    };

    // Entscheidungen (Freigabe, Leads, Radar) lassen sich nur zurueckstellen;
    // erledigt sind sie, wenn dort entschieden wurde, wo sie hingehoeren.
    const entscheidung = this.entscheidungen.find((x) => x.schluessel === id);
    if (entscheidung) {
      if (r.art === "spaeter") {
        d.entscheidungSpaeter[id] = { bis: spaeterBis(r.bis), anzahl: entscheidung.anzahl };
        this.schreibe();
        this.deps.geaendert();
      }
      return this.liste();
    }

    const e = d.eintraege.find((x) => x.id === id);
    if (!e) return this.liste();
    e.geaendertAt = iso;
    if (r.art === "erledigt" && r.ergebnis === "nicht_erreicht") {
      // Nicht erreicht: morgen noch einmal, der Anlass bleibt derselbe.
      e.zustand = "spaeter";
      e.faelligAb = new Date(jetzt + TAG_MS).toISOString();
      e.ergebnis = "nicht_erreicht";
      e.versuche = (e.versuche ?? 0) + 1;
    } else if (r.art === "erledigt") {
      e.zustand = "erledigt";
      e.ergebnis = r.ergebnis ?? null;
      this.deps.signal?.("firma.heute.erledigt", e.companyId);
    } else if (r.art === "spaeter") {
      e.zustand = "spaeter";
      e.faelligAb = spaeterBis(r.bis);
    } else if (r.grund === "person" && e.person) {
      // Falsche Person: Anlass bleibt, beim naechsten Abgleich kommt die naechste Person.
      const liste = (d.personenAusschluss[e.companyId] ??= []);
      const schluessel = personSchluessel(e.person.name);
      if (!liste.includes(schluessel)) liste.push(schluessel);
      for (const x of d.eintraege) if (x.companyId === e.companyId && (x.zustand === "offen" || x.zustand === "spaeter")) x.bereit = false;
      this.schreibe();
      this.deps.geaendert();
      this.anstossen();
      return this.liste();
    } else {
      e.zustand = "verworfen";
      e.ablehnGrund = r.grund ?? null;
      if (r.grund === "firma" || r.grund === "kontakt") d.firmenRuhe[e.companyId] = new Date(jetzt + FIRMEN_RUHE_TAGE * TAG_MS).toISOString();
      if (r.grund === "anlass") d.artRuhe[`${e.companyId}|${e.signalArt}`] = new Date(jetzt + ANLASS_RUHE_TAGE * TAG_MS).toISOString();
      // Nur „Firma passt nicht“ sagt etwas ueber die Firma; die anderen Gruende nicht.
      if (r.grund === "firma") this.deps.signal?.("firma.heute.abgelehnt", e.companyId);
    }
    this.schreibe();
    this.deps.geaendert();
    return this.liste();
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
    const heute = `${jetzt.getFullYear()}-${String(jetzt.getMonth() + 1).padStart(2, "0")}-${String(jetzt.getDate()).padStart(2, "0")}`;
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

function fuerOberflaeche(e: GespeicherterEintrag, rangWert: number): HeuteEintrag {
  return {
    id: e.id,
    art: "anruf",
    companyId: e.companyId,
    companyName: e.companyName,
    person: e.person,
    kanal: e.kanal,
    weitereKanaele: e.weitereKanaele,
    grund: e.grund,
    einordnung: e.einordnung,
    signalArt: e.signalArt,
    signalAm: e.signalAm,
    quellen: e.quellen,
    alertId: e.alertId,
    rang: rangWert,
  };
}

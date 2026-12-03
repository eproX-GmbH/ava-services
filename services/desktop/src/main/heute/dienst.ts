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
import { HEUTE_TAGE, type HeuteEintrag, type HeuteListe, type HeuteRueckmeldung } from "../../shared/heute-types";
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

interface Datei {
  version: 1;
  eintraege: GespeicherterEintrag[];
  /** companyId → Personen, die der Nutzer als falsch abgelehnt hat. */
  personenAusschluss: Record<string, string[]>;
  /** companyId → ISO, bis wann die Firma nach einer Ablehnung ruht. */
  firmenRuhe: Record<string, string>;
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
  /** Wird gerufen, wenn sich die sichtbare Liste geaendert hat (Live-Ereignis). */
  geaendert: () => void;
  jetzt?: () => number;
  log?: (m: string) => void;
}

const leer = (): Datei => ({ version: 1, eintraege: [], personenAusschluss: {}, firmenRuhe: {}, stand: null });

export class HeuteDienst {
  private readonly path: string;
  private daten: Datei | null = null;
  private lauf: Promise<void> | null = null;
  private nochmal = false;
  private statusGesperrt = new Set<string>();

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
          personenAusschluss: roh.personenAusschluss && typeof roh.personenAusschluss === "object" ? roh.personenAusschluss : {},
          firmenRuhe: roh.firmenRuhe && typeof roh.firmenRuhe === "object" ? roh.firmenRuhe : {},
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

  /** Die Liste, wie sie jetzt gilt. Stoesst einen Abgleich an, wenn der letzte alt ist. */
  liste(): HeuteListe {
    const d = this.lade();
    const jetzt = this.jetzt();
    if (!d.stand || jetzt - Date.parse(d.stand) > ABGLEICH_ALT_MS) this.anstossen();
    const { oben, wartend } = waehle(d.eintraege, jetzt, this.gesperrt(jetzt));
    return { eintraege: oben.map((e) => fuerOberflaeche(e, e.rangWert)), wartend, stand: d.stand };
  }

  /** Abgleich im Hintergrund; mehrere Anstoesse waehrend eines Laufs ergeben genau einen weiteren. */
  anstossen(): void {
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
    const d = this.lade();
    const jetzt = this.jetzt();
    const { oben, wartend } = waehle(d.eintraege, jetzt, this.gesperrt(jetzt));
    return JSON.stringify([wartend, oben.map((e) => [e.id, e.person?.name ?? null, e.kanal.art, e.kanal.wert])]);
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

    // 3. Aufraeumen und speichern.
    d.eintraege = d.eintraege.filter((e) => jetzt - Date.parse(e.erstelltAt) < AUFBEWAHREN_TAGE * TAG_MS);
    for (const [companyId, bis] of Object.entries(d.firmenRuhe)) if (Date.parse(bis) <= jetzt) delete d.firmenRuhe[companyId];
    d.stand = new Date(jetzt).toISOString();
    this.schreibe();
    if (this.fingerabdruck() !== vorher) this.deps.geaendert();
    // Blieben Firmen wegen der Obergrenze je Lauf uebrig, gleich weitermachen; aber nur,
    // wenn dieser Lauf etwas geschafft hat (sonst Dauerschleife bei einem Gateway-Ausfall).
    if (fortschritt && alleFirmen.length > firmen.length) this.nochmal = true;
  }

  rueckmeldung(id: string, r: HeuteRueckmeldung): HeuteListe {
    const d = this.lade();
    const e = d.eintraege.find((x) => x.id === id);
    if (!e) return this.liste();
    const jetzt = this.jetzt();
    const iso = new Date(jetzt).toISOString();
    e.geaendertAt = iso;
    if (r.art === "erledigt") {
      e.zustand = "erledigt";
    } else if (r.art === "spaeter") {
      const bis = Date.parse(r.bis);
      // Unlesbares oder vergangenes Datum heisst „morgen“; mehr als 60 Tage gibt es nicht.
      const ziel = Number.isFinite(bis) && bis > jetzt ? Math.min(bis, jetzt + 60 * TAG_MS) : jetzt + TAG_MS;
      e.zustand = "spaeter";
      e.faelligAb = new Date(ziel).toISOString();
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
    }
    this.schreibe();
    this.deps.geaendert();
    return this.liste();
  }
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

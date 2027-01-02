// Ausfuehrung eines geleasten Jobs gegen das Portal. Rein auf den
// Schnittstellen (Portal, Taktgeber) definiert, damit sie sich mit Attrappen
// testen laesst (jobs.test.ts).

import type { Ergebnis, InsolvenzMeldung, Job, TrefferMeldung } from "./gateway-client";
import { bereinigeText, kategorieAusText, type InsolvenzZeile } from "./insolvenz-parser";
import { parseBekanntmachungen, type Treffer } from "./parser";
import { parseStrukturierterInhalt, siBauplan, type StrukturierterInhalt } from "./si-parser";
import { SitzungAbgelaufen, type Suchergebnis } from "./portal";
import { gerichtImBestand } from "./gerichte";
import { NichtImPortal } from "./ids";
import { parseChronologischerAbdruck } from "./cd-parser";
import { pdfZuSeiten } from "./cd-text";
import { AT_SUCHE_SEITE, companyIdAt, trefferAt, type AtSuchseite, type AtDetail, type TrefferAt } from "./at-firmenbuch";
import { meldungenAusVerfahren, type EdikteEintrag, type EdikteVerfahren } from "./at-edikte";
import { companyFullZuTreffer, sogcZuTreffer, uidAusCompanyIdCh, type LindasClient, type TrefferCh, type ZefixAmt, type ZefixClient } from "./ch-zefix";
import { enhetZuTreffer, orgnrAusCompanyIdNo, type BrregClient, type TrefferNo } from "./no-brreg";
import { businessIdAusCompanyIdFi, companyZuTreffer, FI_SEITE, type PrhClient, type TrefferFi } from "./fi-prh";
import { companyIdUk, firmaZuTreffer, meldungenAusFaellen, meldungenAusGazette, type BulkTeil, type FirmaUk, type GazetteEintrag, type InsolvenzFallUk, type TrefferUk } from "./uk-companies-house";

export type PortalSchnittstelle = {
  suche(gericht: string, art: string, nummer: number | string): Promise<Suchergebnis>;
  bekanntmachungenText(): Promise<{ gesperrt: boolean; text: string }>;
  /** SI-XML der Trefferzeile der letzten Suche; null = kein SI-Link (portal.ts). */
  strukturierterInhalt?(zeile: number): Promise<string | null>;
  /** Chronologischer Abdruck als PDF (Fallback ohne SI); null = kein CD-Link. */
  chronologischerAbdruck?(zeile: number): Promise<Buffer | null>;
  /** Treiber am Leben halten, waehrend der Takt wartet. */
  lebenszeichen?(): Promise<void>;
};

export type InsolvenzSchnittstelle = {
  sucheRegistereintrag(gerichtBestand: string, art: string, nummer: number | string): Promise<{ gesperrt: boolean; fehler: string; zeilen: InsolvenzZeile[] }>;
  ladeText(index: number): Promise<string>;
};

/**
 * `warten` bucht die naechste Abfrage. Liefert es false (nur GemeinsamerTakt), soll die Pflege
 * zuruecktreten, weil Importe das Registerportal brauchen: dann nicht abfragen. Mit `zuEnde` darf
 * ein angefangenes Blatt noch fertig werden.
 */
export type TaktSchnittstelle = { warten(o?: { zuEnde?: boolean }): Promise<boolean | void>; frei(): number; /** Letzte Buchung zuruecknehmen: das Portal hat nicht geantwortet. */ zurueck?(): void };

/**
 * Buchungen eines Auftrags am Registerportal. Der Takt bucht vor der Abfrage; gezaehlt bleibt nur,
 * worauf das Portal geantwortet hat (`erhalten`). `abrechnen` gibt den Rest zurueck.
 */
class Abfragekonto {
  private offen = 0;
  constructor(private readonly takt: TaktSchnittstelle) {}
  async warten(o?: { zuEnde?: boolean }): Promise<boolean> {
    if ((await this.takt.warten(o)) === false) return false;
    this.offen++;
    return true;
  }
  erhalten(): void {
    this.offen = Math.max(0, this.offen - 1);
  }
  abrechnen(): void {
    for (; this.offen > 0; this.offen--) this.takt.zurueck?.();
  }
}

/** Oesterreich: JustizOnline-JSON und Ediktsdatei, jeweils mit eigenem Takt. */
export type AtSchnittstelle = {
  firmenbuch: { suche(term: string, page: number, gerichtId?: string, state?: string): Promise<AtSuchseite>; detail(fnr: string): Promise<{ detail: AtDetail | null; gesperrt: boolean }> };
  edikte: { fnSuche(fnr: string): Promise<{ eintraege: EdikteEintrag[]; gesperrt: boolean }>; verfahren(docId: string): Promise<{ verfahren: EdikteVerfahren | null; gesperrt: boolean }> };
  taktFirmenbuch: TaktSchnittstelle;
  taktEdikte: TaktSchnittstelle;
};

/** UK: Companies House (Bulk, Firmenseite, Insolvenz) und Gazette, ein Takt fuer alle Web-Aufrufe. */
export type UkSchnittstelle = {
  companiesHouse: {
    bulkTeile(): Promise<BulkTeil[]>;
    bulkTeilLesen(url: string, zeile: (t: TrefferUk) => Promise<void> | void): Promise<number>;
    firma(nummer: string): Promise<{ firma: FirmaUk | null; gesperrt: boolean }>;
    insolvenz(nummer: string): Promise<{ faelle: InsolvenzFallUk[]; gesperrt: boolean }>;
    gazette(nummer: string): Promise<{ eintraege: GazetteEintrag[]; gesperrt: boolean }>;
  };
  takt: TaktSchnittstelle;
  /** uk_bulk: Buendel an das Gateway melden (Worker: gateway.teilergebnis). */
  teilergebnis: (jobId: string, teil: number, trefferUk: TrefferUk[]) => Promise<void>;
};

/** Schweiz: Zefix (Detail, SHAB-Tag) und LINDAS (Erstabzug), ein Takt fuer Zefix. */
export type ChSchnittstelle = {
  zefix: Pick<ZefixClient, "firma" | "sogcTag" | "aemter">;
  lindas: Pick<LindasClient, "seite">;
  takt: TaktSchnittstelle;
  /** ch_bulk: Seite in Buendeln an das Gateway melden (Worker: gateway.teilergebnis). */
  teilergebnis: (jobId: string, teil: number, trefferCh: TrefferCh[]) => Promise<void>;
};

/** Norwegen: Brreg-Client (Einheit, Rollen, Aenderungsfeed, Gesamtdownload), ein Takt. */
export type NoSchnittstelle = {
  brreg: Pick<BrregClient, "enhet" | "roller" | "oppdateringer" | "lastned">;
  takt: TaktSchnittstelle;
  /** no_bulk: Buendel an das Gateway melden (Worker: gateway.teilergebnis). */
  teilergebnis: (jobId: string, teil: number, trefferNo: TrefferNo[]) => Promise<void>;
};

/** Finnland: PRH-Client (Firma, Seite nach Registrierungsdatum), ein Takt. */
export type FiSchnittstelle = {
  prh: Pick<PrhClient, "firma" | "seite">;
  takt: TaktSchnittstelle;
  /** fi_bulk: Seiten in Buendeln an das Gateway melden (Worker: gateway.teilergebnis). */
  teilergebnis: (jobId: string, teil: number, trefferFi: TrefferFi[]) => Promise<void>;
};

export type AusfuehrungsOptionen = {
  workerId: string;
  portal: PortalSchnittstelle;
  /** Insolvenzportal (lazy; nur fuer Jobs der Art insolvenz). */
  insolvenz?: () => Promise<InsolvenzSchnittstelle>;
  takt: TaktSchnittstelle;
  /** Oesterreich (nur fuer Jobs at_*). */
  at?: AtSchnittstelle;
  /** UK (nur fuer Jobs uk_*). */
  uk?: UkSchnittstelle;
  /** Schweiz (nur fuer Jobs ch_*). */
  ch?: ChSchnittstelle;
  /** Norwegen (nur fuer Jobs no_*). */
  no?: NoSchnittstelle;
  /** Finnland (nur fuer Jobs fi_*). */
  fi?: FiSchnittstelle;
  /** Hoechstzahl Abfragen je Job; muss in die Lease (20 min) passen. */
  maxAbfragenJeJob?: number;
  /** Oesterreich: Anfragen je Job bei 0,5/s (Default 300 ≈ 10 min). */
  maxAbfragenJeAtJob?: number;
  log?: (zeile: string) => void;
  /** Abbruchsignal (Desktop: Nutzer pausiert, Akku, Chat aktiv). */
  abbrechen?: () => boolean;
  /**
   * refresh: strukturierten Registerinhalt je Firma mitladen (S8). Kostet eine
   * zweite Portalabfrage je Firma; Fehler oder fehlender SI-Link lassen den
   * Registertreffer unberuehrt und brechen den Job nicht ab.
   */
  si?: boolean;
  /** refresh: ohne SI den chronologischen Abdruck lesen (Default an). */
  cd?: boolean;
  /** CD-PDF → Stand (Tests ersetzen das; Standard: pdfjs + cd-parser). */
  cdLesen?: (pdf: Buffer, erwarteterName: string) => Promise<StrukturierterInhalt | null>;
};

export const MAX_ABFRAGEN_JE_JOB = 15;

/**
 * Der Auftrag ist noch nicht angefangen und geht zurueck in die Warteschlange, weil Importe auf
 * diesem Rechner das Registerportal brauchen. Kein Fehler (worker.ts zeigt ihn nicht als solchen).
 */
export class Zurueckgestellt extends Error {
  constructor() {
    super("zurueckgestellt: Importe haben Vorrang am Registerportal");
    this.name = "Zurueckgestellt";
  }
}
export const MAX_ABFRAGEN_JE_AT_JOB = 300;
/**
 * uk_bulk: Zeilen je Teilergebnis (ein Delta-Aufruf in master-data) und Pause danach.
 * Entscheidung 2026-09-16: master-data (ein geteilter CPU-Kern) wurde vom Erstimport
 * mit 11 Buendeln je Minute dauerhaft gedrosselt (79 % CPU-Steal), alle Nutzeranfragen
 * standen dahinter an. Standard jetzt schonend: 250 Zeilen, dann 20 s Pause; per Umgebung
 * (REGISTER_DELTA_UK_BUENDEL, REGISTER_DELTA_UK_PAUSE_MS) anpassbar.
 */
export const UK_BULK_BUENDEL = Math.max(50, Math.min(1000, Number(process.env.REGISTER_DELTA_UK_BUENDEL ?? 250) || 250));
export const UK_BULK_PAUSE_MS = Math.max(0, Number(process.env.REGISTER_DELTA_UK_PAUSE_MS ?? 20_000) || 0);

// Die Bekanntmachungsseite enthaelt alle Tage des 8-Wochen-Fensters (rund
// 14.000 Eintraege, fast 2 MB Text). Ein Job je Tag wuerde sie 56-mal laden;
// stattdessen wird der Seitentext je Prozess 30 Minuten vorgehalten.
const BEK_CACHE_MS = 30 * 60_000;
let bekCache: { text: string; at: number } | null = null;

export function leereBekanntmachungsCache(): void {
  bekCache = null;
}

/**
 * Blaetter einer Nummer → Meldungen. Regel wie der Bestand: hat die Nummer nur
 * ein Blatt (auch eines eines frueheren Gerichts), traegt es die reine Id;
 * gibt es zur Nummer ein aktuelles Blatt UND Blaetter frueherer Gerichte,
 * behalten nur die frueheren den Anhang _F<ALTGERICHT>. Das Gericht kommt
 * aus dem Job (Schreibweise des Bestands), nicht aus der Kopfzeile.
 */
export function meldungenJeNummer(treffer: Treffer[], gericht: string): TrefferMeldung[] {
  const gruppen = new Map<string, Treffer[]>();
  for (const t of treffer) {
    const k = `${t.art}|${t.nummer}|${t.zusatz}`;
    gruppen.set(k, [...(gruppen.get(k) ?? []), t]);
  }
  const out: TrefferMeldung[] = [];
  for (const g of gruppen.values()) {
    const mehrere = g.length > 1;
    for (const t of g) out.push({ ...trefferZuMeldung(t, gericht), gericht, frueherSuffix: mehrere && Boolean(t.frueher) });
  }
  return out;
}

export function trefferZuMeldung(t: Treffer, gerichtFallback?: string): TrefferMeldung {
  return {
    gericht: gerichtFallback || t.gericht || "",
    art: t.art,
    nummer: t.nummer,
    zusatz: t.zusatz,
    frueher: t.frueher,
    bundesland: t.bundesland,
    name: t.name,
    sitz: t.sitz,
    status: t.status,
    historie: t.historie,
  };
}

type FrontPayload = { gericht: string; art: string; abNummer: number; maxFehltreffer?: number; offeneLuecken?: number[]; zusaetze?: string[] };
type RefreshPayload = { firmen: Array<{ gericht: string; art: string; nummer: number; zusatz?: string; hinweis?: string }>; grund?: string };
type BekPayload = { tag: string };
type InsolvenzPayload = { firmen: Array<{ companyId: string; gericht: string; art: string; nummer: string; zusatz?: string }>; grund?: string };
/** Firmen anderer Laender: Dafuer gibt es eigene Auftraege, das deutsche Insolvenzportal kennt ihre Register nicht. */
const ANDERES_LAND = /^(?:AT|CH|UK|NO|FI)_/;
type AtFrontPayload = { gerichtId: string; begriff: string; abSeite?: number; state?: string };
type AtFirmenPayload = { firmen: Array<{ companyId: string; fnr: string }>; grund?: string };
type UkBulkPayload = { url: string; datum: string; teil: number; teile: number };
type UkFirmenPayload = { firmen: Array<{ companyId: string; nummer: string }>; grund?: string };
type ChBulkPayload = { offset: number; limit: number; teil: number; teile: number };
type ChSogcPayload = { datum: string };
type ChFirmenPayload = { firmen: Array<{ companyId: string; uid: string }>; grund?: string };
type NoBulkPayload = { datum: string };
type NoOppdateringPayload = { datum: string };
type NoFirmenPayload = { firmen: Array<{ companyId: string; orgnr: string }>; grund?: string };
type FiBulkPayload = { von: string; bis: string };
type FiNeuPayload = { datum: string };
type FiFirmenPayload = { firmen: Array<{ companyId: string; businessId: string }>; grund?: string };
/** ch_bulk: Zeilen je Teilergebnis (ein Delta-Aufruf in master-data) und Pause danach, wie UK. */
export const CH_BULK_BUENDEL = Math.max(50, Math.min(1000, Number(process.env.REGISTER_DELTA_CH_BUENDEL ?? 500) || 500));
export const CH_BULK_PAUSE_MS = Math.max(0, Number(process.env.REGISTER_DELTA_CH_PAUSE_MS ?? 10_000) || 0);
/** no_bulk: Zeilen je Teilergebnis und Pause danach (ein Gesamtdownload, ~1,1 Mio. Zeilen). */
export const NO_BULK_BUENDEL = Math.max(50, Math.min(1000, Number(process.env.REGISTER_DELTA_NO_BUENDEL ?? 500) || 500));
export const NO_BULK_PAUSE_MS = Math.max(0, Number(process.env.REGISTER_DELTA_NO_PAUSE_MS ?? 5_000) || 0);
/** fi_bulk: Seiten je Teilergebnis (5 Seiten = 500 Firmen) und Pause danach. */
export const FI_BULK_SEITEN_JE_TEIL = Math.max(1, Math.min(10, Number(process.env.REGISTER_DELTA_FI_SEITEN ?? 5) || 5));
export const FI_BULK_PAUSE_MS = Math.max(0, Number(process.env.REGISTER_DELTA_FI_PAUSE_MS ?? 5_000) || 0);

export async function fuehreJobAus(job: Job, o: AusfuehrungsOptionen): Promise<Ergebnis> {
  const konto = new Abfragekonto(o.takt);
  try {
    return await fuehreAus(job, o, konto);
  } finally {
    konto.abrechnen();
  }
}

async function fuehreAus(job: Job, o: AusfuehrungsOptionen, konto: Abfragekonto): Promise<Ergebnis> {
  const log = o.log ?? (() => {});
  const max = o.maxAbfragenJeJob ?? MAX_ABFRAGEN_JE_JOB;
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "front") {
    const p = job.payload as unknown as FrontPayload;
    const maxFehl = p.maxFehltreffer ?? 10;
    let hoechsteMitTreffer = p.abNummer - 1;
    const luecken: number[] = [];
    let fehlInFolge = 0;
    let geprueft = 0;
    // Erst alte Luecken einmal nachpruefen (dann fallen sie weg), dann hochzaehlen.
    const kandidaten: Array<{ n: number; luecke: boolean }> = [];
    for (const l of (p.offeneLuecken ?? []).slice(0, Math.floor(max / 3))) kandidaten.push({ n: l, luecke: true });
    for (let n = p.abNummer; kandidaten.length < max; n++) kandidaten.push({ n, luecke: false });

    for (const k of kandidaten) {
      if (o.abbrechen?.()) break;
      if (basis.abfragen >= max) break;
      if (!k.luecke && fehlInFolge >= maxFehl) break;
      if (!(await konto.warten())) {
        if (basis.abfragen === 0) throw new Zurueckgestellt();
        break;
      }
      geprueft++;
      const r = await o.portal.suche(p.gericht, p.art, k.n);
      basis.abfragen++;
      if (r.gesperrt) {
        log(`front ${p.gericht} ${p.art}: Portal gesperrt bei ${k.n}`);
        return { ...basis, gesperrt: true, treffer: basis.treffer };
      }
      konto.erhalten();
      // Nur Blaetter dieser Nummer zaehlen (Zusatzvarianten, Altgerichte).
      const passend = r.treffer.filter((t) => t.kopfGeparst && t.nummer === k.n);
      if (passend.length > 0) {
        basis.treffer.push(...meldungenJeNummer(passend, p.gericht));
        if (!k.luecke) {
          hoechsteMitTreffer = k.n;
          fehlInFolge = 0;
          // Zwischenzeitliche Fehltreffer unterhalb sind Luecken (verzoegert sichtbar).
        }
      } else if (!k.luecke) {
        fehlInFolge++;
        luecken.push(k.n);
      }
    }
    // Vorzeitig beendet (Importe haben Vorrang): noch nicht nachgepruefte alte Luecken behalten.
    const ungeprueft = kandidaten.slice(geprueft).filter((k) => k.luecke).map((k) => k.n);
    const offeneLuecken = [...ungeprueft, ...luecken.filter((n) => n < hoechsteMitTreffer)].slice(-200);
    log(`front ${p.gericht} ${p.art}: ${basis.abfragen} Abfragen, ${basis.treffer.length} Treffer, Front ${hoechsteMitTreffer}, Luecken ${offeneLuecken.length}`);
    return { ...basis, front: { maxNummer: Math.max(hoechsteMitTreffer, p.abNummer - 1), offeneLuecken, zusaetze: p.zusaetze } };
  }

  if (job.art === "bekanntmachungen") {
    const p = job.payload as unknown as BekPayload;
    let text: string;
    if (bekCache && Date.now() - bekCache.at < BEK_CACHE_MS) {
      text = bekCache.text;
      basis.abfragen = 0;
    } else {
      // Eine einzelne Abfrage: zu Ende bringen statt den Auftrag als Fehlversuch zurueckzugeben.
      if (!(await konto.warten({ zuEnde: true }))) throw new Zurueckgestellt();
      const r = await o.portal.bekanntmachungenText();
      basis.abfragen = 1;
      if (r.gesperrt) return { ...basis, gesperrt: true };
      konto.erhalten();
      text = r.text;
      bekCache = { text, at: Date.now() };
    }
    const alle = parseBekanntmachungen(text);
    const desTages = alle.filter((b) => b.tagIso === p.tag);
    log(`bekanntmachungen ${p.tag}: ${desTages.length} von ${alle.length} Eintraegen`);
    return {
      ...basis,
      bekanntmachungen: desTages.map(({ tagIso: _t, kopf: _k, geparst: _g, ...rest }) => rest),
    };
  }

  if (job.art === "insolvenz") {
    if (!o.insolvenz) throw new Error("Insolvenzportal nicht verfuegbar");
    const p = job.payload as unknown as InsolvenzPayload;
    const portal = await o.insolvenz();
    const meldungen: InsolvenzMeldung[] = [];
    const geprueft: string[] = [];
    // Nicht pruefbare Firmen gelten nie als geprueft: Ohne Abfrage gibt es auch kein "keine Insolvenz".
    const ausgelassen: string[] = [];
    for (const f of p.firmen) {
      if (o.abbrechen?.()) break;
      if (basis.abfragen >= max) break; // Rest bleibt faellig und kommt mit dem naechsten Cron
      if (ANDERES_LAND.test(f.companyId)) {
        ausgelassen.push(f.companyId);
        continue;
      }
      const eigene: InsolvenzMeldung[] = [];
      try {
        await o.takt.warten();
        const r = await portal.sucheRegistereintrag(f.gericht, f.art, f.nummer);
        basis.abfragen++;
        if (r.gesperrt) return { ...basis, gesperrt: true, insolvenz: { meldungen, geprueft } };
        // Nur Zeilen, deren Registereintrag exakt unsere Firma ist (Zusatzvarianten ausschliessen).
        const passend = r.zeilen.filter((z) => z.registereintrag && z.registereintrag.companyId === f.companyId);
        for (const z of passend) {
          if (basis.abfragen >= max + 10) break; // Texte zaehlen mit, kleiner Puffer je Job
          await o.takt.warten();
          const html = await portal.ladeText(z.index);
          basis.abfragen++;
          const text = bereinigeText(html);
          eigene.push({ companyId: f.companyId, aktenzeichen: z.aktenzeichen, insolvenzgericht: z.insolvenzgericht, datum: z.datumIso, gegenstand: kategorieAusText(text || z.name), text });
        }
      } catch (err) {
        if (err instanceof NichtImPortal) {
          ausgelassen.push(f.companyId);
          log(`insolvenz ${f.companyId}: ${err.message}`);
          continue;
        }
        // Browser oder Portal haengt: Was schon geprueft ist, behalten; der Rest bleibt faellig.
        // Ist noch nichts geprueft, faellt der Auftrag wie bisher zurueck und der Browser startet neu.
        if (geprueft.length === 0) throw err;
        log(`insolvenz ${f.companyId}: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]}; Auftrag endet nach ${geprueft.length} Firmen`);
        break;
      }
      meldungen.push(...eigene);
      geprueft.push(f.companyId);
    }
    log(`insolvenz (${p.grund ?? "?"}): ${geprueft.length} Firmen geprueft, ${meldungen.length} Veroeffentlichungen, ${basis.abfragen} Abfragen${ausgelassen.length ? `, ausgelassen: ${ausgelassen.join(", ")}` : ""}`);
    return { ...basis, insolvenz: { meldungen, geprueft } };
  }

  if (job.art === "uk_bulk" || job.art === "uk_refresh" || job.art === "uk_insolvenz") {
    if (!o.uk) throw new Error("UK-Schnittstellen nicht verfuegbar");
    return fuehreUkJobAus(job, o, o.uk, o.maxAbfragenJeAtJob ?? MAX_ABFRAGEN_JE_AT_JOB, log);
  }

  if (job.art === "at_front" || job.art === "at_refresh" || job.art === "at_insolvenz") {
    if (!o.at) throw new Error("Oesterreich-Schnittstellen nicht verfuegbar");
    return fuehreAtJobAus(job, o, o.at, o.maxAbfragenJeAtJob ?? MAX_ABFRAGEN_JE_AT_JOB, log);
  }

  if (job.art === "ch_bulk" || job.art === "ch_sogc" || job.art === "ch_refresh") {
    if (!o.ch) throw new Error("Schweiz-Schnittstellen nicht verfuegbar");
    return fuehreChJobAus(job, o, o.ch, o.maxAbfragenJeAtJob ?? MAX_ABFRAGEN_JE_AT_JOB, log);
  }

  if (job.art === "no_bulk" || job.art === "no_oppdatering" || job.art === "no_refresh") {
    if (!o.no) throw new Error("Norwegen-Schnittstellen nicht verfuegbar");
    return fuehreNoJobAus(job, o, o.no, log);
  }

  if (job.art === "fi_bulk" || job.art === "fi_neu" || job.art === "fi_refresh") {
    if (!o.fi) throw new Error("Finnland-Schnittstellen nicht verfuegbar");
    return fuehreFiJobAus(job, o, o.fi, log);
  }

  // refresh
  const p = job.payload as unknown as RefreshPayload;
  const siAktiv = o.si === true && typeof o.portal.strukturierterInhalt === "function";
  const cdAktiv = siAktiv && o.cd !== false && typeof o.portal.chronologischerAbdruck === "function";
  const cdLesen = o.cdLesen ?? (async (pdf: Buffer, name: string) => parseChronologischerAbdruck(await pdfZuSeiten(pdf), name));
  const si = { geladen: 0, ohneLink: 0, fehler: 0 };
  let cdGeladen = 0;
  const unbearbeitet: RefreshPayload["firmen"] = [];
  const kostenJeFirma = siAktiv ? 2 : 1;
  for (const f of p.firmen) {
    konto.abrechnen(); // Plaetze der vorigen Firma, die ohne Antwort blieben
    if (o.abbrechen?.() || basis.abfragen + kostenJeFirma > max) {
      unbearbeitet.push(f);
      continue;
    }
    // Befund 2026-10-12: Die Browser-Sitzung starb im Leerlauf des Takts
    // zwischen Suche und SI-Klick (Renderer-Timeout, welcome.xhtml). Deshalb
    // alle Takt-Slots VOR der Suche nehmen und den SI sofort danach klicken.
    if (!(await warteTakt(o, konto, kostenJeFirma))) {
      unbearbeitet.push(f);
      continue;
    }
    let r: Suchergebnis;
    try {
      r = await o.portal.suche(f.gericht, f.art, f.nummer);
    } catch (err) {
      // Dieses Gericht gibt es im Portal nicht: kein neuer Versuch, die uebrigen Firmen laufen weiter.
      if (!(err instanceof NichtImPortal)) throw err;
      log(`refresh ${f.gericht} ${f.art} ${f.nummer}: ausgelassen, ${err.message}`);
      continue;
    }
    basis.abfragen++;
    if (r.gesperrt) return { ...basis, gesperrt: true, unbearbeitet: [f, ...unbearbeitet] };
    konto.erhalten();
    const passend = r.treffer.filter((t) => t.kopfGeparst && t.nummer === f.nummer && (!f.zusatz || t.zusatz === f.zusatz.toUpperCase()));
    // Unter dem Gericht des Bestands melden: Ein Auftrag mit Kurzform ("Ludwigshafen") legte sonst
    // eine zweite companyId fuer dieselbe Firma an.
    const meldungen = meldungenJeNummer(passend, gerichtImBestand(f.gericht) ?? f.gericht);
    for (const m of meldungen) {
      if (f.hinweis === "loeschung_angekuendigt" && m.status === "ACTIVE") m.status = "LOESCHUNG_ANGEKUENDIGT";
      basis.treffer.push(m);
    }
    if (!siAktiv || passend.length === 0) continue;
    // SI nur fuer das aktuelle Blatt (nicht die Altgerichts-Variante) und nur,
    // wenn es eine Meldung dazu gibt. Jeder Fehler bleibt bei dieser Firma.
    const ziel = passend.find((t) => !t.frueher) ?? passend[0];
    const meldung = meldungen.find((m) => m.zusatz === ziel.zusatz && m.frueher === ziel.frueher);
    if (!meldung) continue;
    const zeile = r.treffer.indexOf(ziel);
    try {
      let xml: string | null = null;
      let siFehler: string | null = null;
      try {
        xml = await o.portal.strukturierterInhalt!(zeile); // eslint-disable-line @typescript-eslint/no-non-null-assertion
      } catch (err) {
        if (err instanceof Error && /gesperrt/i.test(err.message)) throw err;
        // Sitzung abgelaufen: einmal neu suchen und wiederholen, wenn das Budget reicht.
        if (!(err instanceof SitzungAbgelaufen) || basis.abfragen + 2 > max) {
          // Anderer SI-Fehler (Datei kam nicht, Treiber): unten auf den CD ausweichen.
          siFehler = err instanceof Error ? err.message : String(err);
          basis.abfragen++;
          // Haengt der Renderer, bringt ein CD-Klick in derselben Sitzung nichts
          // mehr; die naechste Firma startet ueber die Startseite neu.
          if (/renderer|antwortet nicht|timed out/i.test(siFehler)) {
            si.fehler++;
            log(`refresh ${f.gericht} ${f.art} ${f.nummer}: SI fehlgeschlagen: ${siFehler.split("\n")[0]} — Sitzung haengt, kein CD-Versuch`);
            continue;
          }
          log(`refresh ${f.gericht} ${f.art} ${f.nummer}: SI fehlgeschlagen: ${siFehler.split("\n")[0]}${cdAktiv ? " — versuche CD" : ""}`);
        } else {
        log(`refresh ${f.gericht} ${f.art} ${f.nummer}: ${err.message} — neue Suche, zweiter Versuch`);
        if (!(await warteTakt(o, konto, 2, true))) throw new Error("Registerportal ausgelastet, zweiter Versuch entfaellt");
        const r2 = await o.portal.suche(f.gericht, f.art, f.nummer);
        basis.abfragen++;
        if (r2.gesperrt) return { ...basis, gesperrt: true, si, unbearbeitet };
        konto.erhalten();
        const ziel2 = r2.treffer.find((t) => t.kopfGeparst && t.nummer === f.nummer && t.zusatz === ziel.zusatz && t.frueher === ziel.frueher);
        if (!ziel2) throw new Error("SI: Trefferzeile nach neuer Suche nicht gefunden");
        try {
          xml = await o.portal.strukturierterInhalt!(r2.treffer.indexOf(ziel2)); // eslint-disable-line @typescript-eslint/no-non-null-assertion
        } catch (err2) {
          // Liefert das Portal auch beim zweiten Mal nur seine Startseite, gibt es
          // fuer dieses Blatt keinen SI (NRW, Duesseldorf HRB 106077): CD versuchen.
          if (!(err2 instanceof SitzungAbgelaufen)) throw err2;
          basis.abfragen++;
          siFehler = err2.message;
          log(`refresh ${f.gericht} ${f.art} ${f.nummer}: SI auch nach neuer Suche nicht lieferbar${cdAktiv ? " — versuche CD" : ""}`);
        }
        }
      }
      if (xml !== null) {
        basis.abfragen++;
        konto.erhalten();
        // Firmenname der Trefferzeile als Schutz gegen verwechselte Rechtstraeger.
        const inhalt = parseStrukturierterInhalt(xml, meldung.name);
        if (inhalt) {
          meldung.si = inhalt;
          si.geladen++;
          continue;
        }
        log(`refresh ${f.gericht} ${f.art} ${f.nummer}: SI-XML nicht lesbar (${xml.length} Zeichen, Aufbau: ${siBauplan(xml)}) — versuche CD`);
      }
      // Kein SI-Link, unlesbar oder SI-Fehler: chronologischer Abdruck (eine weitere Abfrage).
      if (!cdAktiv || basis.abfragen + 1 > max) {
        if (xml === null && !siFehler) si.ohneLink++;
        else si.fehler++;
        continue;
      }
      if (!(await warteTakt(o, konto, 1, true))) throw new Error("Registerportal ausgelastet, Abdruck nicht geladen");
      const pdf = await o.portal.chronologischerAbdruck!(zeile); // eslint-disable-line @typescript-eslint/no-non-null-assertion
      if (pdf === null) {
        si.ohneLink++;
        continue;
      }
      basis.abfragen++;
      konto.erhalten();
      const inhalt = await cdLesen(pdf, meldung.name);
      if (!inhalt) {
        si.fehler++;
        log(`refresh ${f.gericht} ${f.art} ${f.nummer}: CD nicht lesbar (${pdf.length} Bytes)`);
        continue;
      }
      meldung.si = inhalt;
      si.geladen++;
      cdGeladen++;
    } catch (err) {
      const grund = err instanceof Error ? err.message : String(err);
      if (/gesperrt/i.test(grund)) return { ...basis, gesperrt: true, si, unbearbeitet };
      si.fehler++;
      log(`refresh ${f.gericht} ${f.art} ${f.nummer}: SI fehlgeschlagen: ${grund}`);
    }
  }
  log(`refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${basis.treffer.length} Treffer${siAktiv ? `, SI ${si.geladen} geladen${cdGeladen ? ` (davon ${cdGeladen} per CD)` : ""} / ${si.ohneLink} ohne Link / ${si.fehler} Fehler` : ""}${unbearbeitet.length ? `, ${unbearbeitet.length} unbearbeitet` : ""}`);
  return { ...basis, ...(siAktiv ? { si } : {}), ...(unbearbeitet.length ? { unbearbeitet } : {}) };
}

async function fuehreAtJobAus(job: Job, o: AusfuehrungsOptionen, at: AtSchnittstelle, max: number, log: (z: string) => void): Promise<Ergebnis> {
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "at_front") {
    // Aufzaehlung je (Gericht, Begriff): Seiten zu 10, bis numResults erreicht
    // oder das Job-Budget aufgebraucht ist (dann Fortsetzung ueber atFront).
    const p = job.payload as unknown as AtFrontPayload;
    const trefferAt_: TrefferAt[] = [];
    let seite = p.abSeite ?? 0;
    let gesamt = 0;
    let fertig = false;
    while (basis.abfragen < max) {
      if (o.abbrechen?.()) break;
      await at.taktFirmenbuch.warten();
      const r = await at.firmenbuch.suche(p.begriff, seite, p.gerichtId, p.state ?? "ACTIVE");
      basis.abfragen++;
      if (r.gesperrt) return { ...basis, gesperrt: true, trefferAt: trefferAt_, atFront: { begriff: p.begriff, naechsteSeite: seite, fertig: false, gesamt } };
      gesamt = r.gesamt;
      for (const t of r.treffer) trefferAt_.push(trefferAt(t, p.gerichtId));
      seite++;
      if (r.treffer.length < AT_SUCHE_SEITE || seite * AT_SUCHE_SEITE >= gesamt) {
        fertig = true;
        break;
      }
    }
    log(`at_front ${p.gerichtId} "${p.begriff}": ${basis.abfragen} Seiten, ${trefferAt_.length} von ${gesamt} Firmen${fertig ? "" : ", Fortsetzung ab Seite " + seite}`);
    return { ...basis, trefferAt: trefferAt_, atFront: { begriff: p.begriff, naechsteSeite: seite, fertig, gesamt } };
  }

  if (job.art === "at_refresh") {
    // Detail je FN: Rechtsform, Adresse, Status (2 Anfragen je Firma: Suche nach Versions-Id, Detail).
    const p = job.payload as unknown as AtFirmenPayload;
    const trefferAt_: TrefferAt[] = [];
    for (const f of p.firmen) {
      if (o.abbrechen?.() || basis.abfragen + 2 > max) break;
      await at.taktFirmenbuch.warten();
      const r = await at.firmenbuch.detail(f.fnr);
      basis.abfragen += 2;
      if (r.gesperrt) return { ...basis, gesperrt: true, trefferAt: trefferAt_ };
      if (!r.detail) continue; // unbekannt: Bestand bleibt, kein Loeschen
      const gerichtId = gerichtIdAus(job.payload, f.companyId);
      trefferAt_.push(trefferAt(r.detail, gerichtId));
    }
    log(`at_refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${trefferAt_.length} Treffer`);
    return { ...basis, trefferAt: trefferAt_ };
  }

  // at_insolvenz: Ediktsdatei je FN, alle Bekanntmachungen jedes Verfahrens (idempotent im Gateway).
  const p = job.payload as unknown as AtFirmenPayload;
  const meldungen: InsolvenzMeldung[] = [];
  const geprueft: string[] = [];
  for (const f of p.firmen) {
    if (o.abbrechen?.() || basis.abfragen >= max) break;
    await at.taktEdikte.warten();
    const r = await at.edikte.fnSuche(f.fnr);
    basis.abfragen++;
    if (r.gesperrt) return { ...basis, gesperrt: true, insolvenz: { meldungen, geprueft } };
    for (const e of r.eintraege) {
      await at.taktEdikte.warten();
      const v = await at.edikte.verfahren(e.docId);
      basis.abfragen++;
      if (v.gesperrt) return { ...basis, gesperrt: true, insolvenz: { meldungen, geprueft } };
      // Nur Verfahren, deren FN exakt unsere Firma ist.
      if (!v.verfahren?.fn) continue;
      let cid: string;
      try {
        cid = companyIdAt(v.verfahren.fn);
      } catch {
        continue;
      }
      if (cid !== f.companyId) continue;
      meldungen.push(...meldungenAusVerfahren(v.verfahren, f.companyId));
    }
    geprueft.push(f.companyId);
  }
  log(`at_insolvenz (${p.grund ?? "?"}): ${geprueft.length} Firmen geprueft, ${meldungen.length} Bekanntmachungen, ${basis.abfragen} Abfragen`);
  return { ...basis, insolvenz: { meldungen, geprueft } };
}

/** Gericht fuer den Refresh: aus dem Payload (je Firma oder je Job), sonst leer (Gateway behaelt den Bestand). */
function gerichtIdAus(payload: Record<string, unknown>, companyId: string): string {
  const firmen = payload.firmen as Array<{ companyId: string; gerichtId?: string }> | undefined;
  return firmen?.find((f) => f.companyId === companyId)?.gerichtId ?? (typeof payload.gerichtId === "string" ? payload.gerichtId : "");
}

async function fuehreUkJobAus(job: Job, o: AusfuehrungsOptionen, uk: UkSchnittstelle, max: number, log: (z: string) => void): Promise<Ergebnis> {
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "uk_bulk") {
    // Ein Teil des Monatsabzugs: ZIP laden, CSV streamen, in Buendeln an das
    // Gateway melden (Teilergebnisse verlaengern die Lease). Abbruch ist
    // erlaubt: das Gateway kennt die gemeldeten Buendel, der Job faellt zurueck.
    const p = job.payload as unknown as UkBulkPayload;
    let buendel: TrefferUk[] = [];
    let teil = 0;
    let abgebrochen = false;
    let tLetzte = Date.now();
    // 2026-10-04: Nach einem Neustart liest der Worker den Teil von vorn. Schon
    // verbuchte Buendel (payload.teile_verarbeitet) ueberspringen, ohne Meldung
    // und ohne Pause. Vorher brauchte allein das erneute Bestaetigen von 360
    // Buendeln zwei Stunden (20 s Pause je Buendel).
    const schonVerbucht = new Set<number>(((job.payload as { teile_verarbeitet?: number[] }).teile_verarbeitet ?? []).filter((n) => Number.isInteger(n)));
    let uebersprungen = 0;
    const melden = async () => {
      if (buendel.length === 0) return;
      teil++;
      if (schonVerbucht.has(teil)) {
        uebersprungen++;
        buendel = [];
        tLetzte = Date.now();
        return;
      }
      if (uebersprungen > 0) {
        log(`uk_bulk Teil ${p.teil}: ${uebersprungen} bereits verbuchte Buendel uebersprungen`);
        uebersprungen = 0;
      }
      const tLesen = Date.now() - tLetzte;
      const t0 = Date.now();
      await uk.teilergebnis(job.id, teil, buendel);
      if (teil % 10 === 0) log(`uk_bulk Teil ${p.teil} Buendel ${teil}: lesen ${tLesen} ms, melden ${Date.now() - t0} ms`);
      tLetzte = Date.now();
      buendel = [];
      // Schonender Takt: master-data zwischen zwei Buendeln Luft lassen.
      if (UK_BULK_PAUSE_MS > 0) await new Promise((r) => setTimeout(r, UK_BULK_PAUSE_MS));
    };
    await uk.takt.warten();
    basis.abfragen++;
    const zeilen = await uk.companiesHouse.bulkTeilLesen(p.url, async (t) => {
      if (abgebrochen) return;
      if (o.abbrechen?.()) {
        abgebrochen = true;
        return;
      }
      buendel.push(t);
      if (buendel.length >= UK_BULK_BUENDEL) await melden();
    });
    if (abgebrochen) throw new Error(`uk_bulk Teil ${p.teil} abgebrochen nach ${teil} Buendeln`);
    await melden();
    log(`uk_bulk ${p.datum} Teil ${p.teil}/${p.teile}: ${zeilen} Zeilen in ${teil} Buendeln`);
    return { ...basis, ukBulk: { datum: p.datum, teil: p.teil, teile: p.teile, zeilen, teilergebnisse: teil } };
  }

  if (job.art === "uk_refresh") {
    const p = job.payload as unknown as UkFirmenPayload;
    const trefferUk: TrefferUk[] = [];
    for (const f of p.firmen) {
      if (o.abbrechen?.() || basis.abfragen >= max) break;
      await uk.takt.warten();
      const r = await uk.companiesHouse.firma(f.nummer);
      basis.abfragen++;
      if (r.gesperrt) return { ...basis, gesperrt: true, trefferUk };
      if (!r.firma) continue; // unbekannt: Bestand bleibt
      const t = firmaZuTreffer(r.firma);
      if (t) trefferUk.push(t);
    }
    log(`uk_refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${trefferUk.length} Treffer`);
    return { ...basis, trefferUk };
  }

  // uk_insolvenz: Insolvenzseite plus Gazette je Firma.
  const p = job.payload as unknown as UkFirmenPayload;
  const meldungen: InsolvenzMeldung[] = [];
  const geprueft: string[] = [];
  for (const f of p.firmen) {
    if (o.abbrechen?.() || basis.abfragen + 2 > max) break;
    let cid: string;
    try {
      cid = companyIdUk(f.nummer);
    } catch {
      continue;
    }
    if (cid !== f.companyId) continue;
    await uk.takt.warten();
    const i = await uk.companiesHouse.insolvenz(f.nummer);
    basis.abfragen++;
    if (i.gesperrt) return { ...basis, gesperrt: true, insolvenz: { meldungen, geprueft } };
    meldungen.push(...meldungenAusFaellen(i.faelle, f.companyId));
    await uk.takt.warten();
    const g = await uk.companiesHouse.gazette(f.nummer);
    basis.abfragen++;
    if (g.gesperrt) return { ...basis, gesperrt: true, insolvenz: { meldungen, geprueft } };
    meldungen.push(...meldungenAusGazette(g.eintraege, f.companyId));
    geprueft.push(f.companyId);
  }
  log(`uk_insolvenz (${p.grund ?? "?"}): ${geprueft.length} Firmen geprueft, ${meldungen.length} Meldungen, ${basis.abfragen} Abfragen`);
  return { ...basis, insolvenz: { meldungen, geprueft } };
}

async function fuehreChJobAus(job: Job, o: AusfuehrungsOptionen, ch: ChSchnittstelle, max: number, log: (z: string) => void): Promise<Ergebnis> {
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "ch_bulk") {
    // Eine LINDAS-Seite (ORDER BY Firmen-IRI, OFFSET/LIMIT), in Buendeln an das
    // Gateway; schon verbuchte Buendel nach Neustart ueberspringen (wie uk_bulk).
    const p = job.payload as unknown as ChBulkPayload;
    const schonVerbucht = new Set<number>(((job.payload as { teile_verarbeitet?: number[] }).teile_verarbeitet ?? []).filter((n) => Number.isInteger(n)));
    await ch.takt.warten();
    basis.abfragen++;
    const zeilen = await ch.lindas.seite(p.offset, p.limit);
    let teil = 0;
    let gemeldet = 0;
    for (let i = 0; i < zeilen.length; i += CH_BULK_BUENDEL) {
      teil++;
      if (schonVerbucht.has(teil)) continue;
      if (o.abbrechen?.()) throw new Error(`ch_bulk Seite ${p.teil} abgebrochen nach ${teil - 1} Buendeln`);
      await ch.teilergebnis(job.id, teil, zeilen.slice(i, i + CH_BULK_BUENDEL));
      gemeldet++;
      if (CH_BULK_PAUSE_MS > 0 && i + CH_BULK_BUENDEL < zeilen.length) await new Promise((r) => setTimeout(r, CH_BULK_PAUSE_MS));
    }
    log(`ch_bulk Seite ${p.teil}/${p.teile} (ab ${p.offset}): ${zeilen.length} Zeilen in ${teil} Buendeln, ${gemeldet} gemeldet`);
    return { ...basis, chBulk: { offset: p.offset, limit: p.limit, zeilen: zeilen.length, teilergebnisse: gemeldet, letzteSeite: zeilen.length < p.limit } };
  }

  if (job.art === "ch_sogc") {
    // Alle SHAB-Publikationen eines Tages: Neueintragungen, Mutationen,
    // Loeschungen, Konkurse. Eine Abfrage, keine Nummernfront noetig.
    const p = job.payload as unknown as ChSogcPayload;
    await ch.takt.warten();
    basis.abfragen++;
    const r = await ch.zefix.sogcTag(p.datum);
    if (r.gesperrt) return { ...basis, gesperrt: true };
    const aemter = await ch.zefix.aemter().catch(() => null as Map<number, ZefixAmt> | null);
    const jeUid = new Map<string, TrefferCh>();
    for (const e of r.eintraege) {
      const t = sogcZuTreffer(e, aemter);
      if (!t) continue;
      // Mehrere Meldungen zur selben Firma am Tag: die strengste Statusfolge gewinnt.
      const alt = jeUid.get(t.uid);
      if (!alt) jeUid.set(t.uid, t);
      else {
        if (t.status === "CLOSED" || (t.status === "LOESCHUNG_ANGEKUENDIGT" && alt.status === "ACTIVE")) alt.status = t.status;
        if (t.insolvenz === "EROEFFNET") alt.insolvenz = "EROEFFNET";
        alt.name = t.name;
      }
    }
    const trefferCh = [...jeUid.values()];
    log(`ch_sogc ${p.datum}: ${r.eintraege.length} Publikationen, ${trefferCh.length} Firmen`);
    return { ...basis, trefferCh };
  }

  // ch_refresh: Zefix-Detail je Firma (Stammdaten + strukturierter Inhalt).
  const p = job.payload as unknown as ChFirmenPayload;
  const trefferCh: TrefferCh[] = [];
  const aemter = await ch.zefix.aemter().catch(() => null as Map<number, ZefixAmt> | null);
  for (const f of p.firmen) {
    if (o.abbrechen?.() || basis.abfragen >= max) break;
    const uid = f.uid || uidAusCompanyIdCh(f.companyId);
    if (!uid) continue;
    await ch.takt.warten();
    const r = await ch.zefix.firma(uid);
    basis.abfragen++;
    if (r.gesperrt) return { ...basis, gesperrt: true, trefferCh };
    if (!r.firma) continue; // unbekannt: Bestand bleibt
    const t = companyFullZuTreffer(r.firma, aemter);
    if (t) trefferCh.push(t);
  }
  log(`ch_refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${trefferCh.length} Treffer`);
  return { ...basis, trefferCh };
}

async function fuehreNoJobAus(job: Job, o: AusfuehrungsOptionen, no: NoSchnittstelle, log: (z: string) => void): Promise<Ergebnis> {
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "no_bulk") {
    // Gesamtdownload gestreamt, Buendel je NO_BULK_BUENDEL an das Gateway; schon
    // verbuchte Buendel nach Neustart ueberspringen (Reihenfolge der Datei ist stabil
    // genug fuer einen Lauf; nach Tagen lieber neu beginnen).
    const p = job.payload as unknown as NoBulkPayload;
    const schonVerbucht = new Set<number>(((job.payload as { teile_verarbeitet?: number[] }).teile_verarbeitet ?? []).filter((n) => Number.isInteger(n)));
    await no.takt.warten();
    basis.abfragen++;
    let puffer: TrefferNo[] = [];
    let teil = 0;
    let gemeldet = 0;
    const melden = async () => {
      teil++;
      if (!schonVerbucht.has(teil)) {
        if (o.abbrechen?.()) throw new Error(`no_bulk abgebrochen nach ${teil - 1} Buendeln`);
        await no.teilergebnis(job.id, teil, puffer);
        gemeldet++;
        if (NO_BULK_PAUSE_MS > 0) await new Promise((r) => setTimeout(r, NO_BULK_PAUSE_MS));
      }
      puffer = [];
    };
    const zeilen = await no.brreg.lastned(async (t) => {
      puffer.push(t);
      if (puffer.length >= NO_BULK_BUENDEL) await melden();
    });
    if (puffer.length > 0) await melden();
    log(`no_bulk ${p.datum}: ${zeilen} Zeilen in ${teil} Buendeln, ${gemeldet} gemeldet`);
    return { ...basis, noBulk: { datum: p.datum, zeilen, teilergebnisse: gemeldet } };
  }

  if (job.art === "no_oppdatering") {
    // Aenderungen eines Tages: Orgnr-Liste aus dem Feed, Detail je Orgnr.
    const p = job.payload as unknown as NoOppdateringPayload;
    const ab = `${p.datum}T00:00:00.000Z`;
    const bisDatum = new Date(Date.parse(ab) + 86_400_000).toISOString();
    const feed = await no.brreg.oppdateringer(ab, bisDatum, async () => void (await no.takt.warten()));
    basis.abfragen += feed.abfragen;
    if (feed.gesperrt) return { ...basis, gesperrt: true };
    const trefferNo: TrefferNo[] = [];
    let unbekannt = 0;
    for (const [orgnr] of feed.aenderungen) {
      if (o.abbrechen?.()) break;
      await no.takt.warten();
      const r = await no.brreg.enhet(orgnr);
      basis.abfragen++;
      if (r.gesperrt) return { ...basis, gesperrt: true, trefferNo };
      if (!r.enhet) {
        unbekannt++;
        continue;
      }
      const t = enhetZuTreffer(r.enhet);
      if (t) trefferNo.push(t);
    }
    log(`no_oppdatering ${p.datum}: ${feed.aenderungen.size} Aenderungen, ${trefferNo.length} Treffer, ${unbekannt} ohne Detail`);
    return { ...basis, trefferNo };
  }

  // no_refresh: Einheit plus Rollen je Pool-Firma (Stammdaten + strukturierter Inhalt).
  const p = job.payload as unknown as NoFirmenPayload;
  const trefferNo: TrefferNo[] = [];
  for (const f of p.firmen) {
    if (o.abbrechen?.()) break;
    const orgnr = f.orgnr || orgnrAusCompanyIdNo(f.companyId);
    if (!orgnr) continue;
    await no.takt.warten();
    const r = await no.brreg.enhet(orgnr);
    basis.abfragen++;
    if (r.gesperrt) return { ...basis, gesperrt: true, trefferNo };
    if (!r.enhet) continue;
    await no.takt.warten();
    const rollen = await no.brreg.roller(orgnr);
    basis.abfragen++;
    const t = enhetZuTreffer(r.enhet, rollen.gesperrt ? [] : rollen.rollen);
    if (t) trefferNo.push(t);
  }
  log(`no_refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${trefferNo.length} Treffer`);
  return { ...basis, trefferNo };
}

async function fuehreFiJobAus(job: Job, o: AusfuehrungsOptionen, fi: FiSchnittstelle, log: (z: string) => void): Promise<Ergebnis> {
  const basis: Ergebnis = { workerId: o.workerId, abfragen: 0, treffer: [] };

  if (job.art === "fi_bulk" || job.art === "fi_neu") {
    // Zeitscheibe nach Registrierungsdatum, Seite fuer Seite. fi_bulk meldet
    // Buendel von FI_BULK_SEITEN_JE_TEIL Seiten (verbuchte nach Neustart
    // ueberspringen), fi_neu gibt den Tag am Stueck zurueck.
    const { von, bis } = job.art === "fi_bulk" ? (job.payload as unknown as FiBulkPayload) : { von: (job.payload as unknown as FiNeuPayload).datum, bis: (job.payload as unknown as FiNeuPayload).datum };
    const schonVerbucht = new Set<number>(((job.payload as { teile_verarbeitet?: number[] }).teile_verarbeitet ?? []).filter((n) => Number.isInteger(n)));
    const alle: TrefferFi[] = [];
    let puffer: TrefferFi[] = [];
    let gemeldet = 0;
    let gesamt = -1;
    let seiten = 0;
    for (let page = 1; page < 100_000; page++) {
      if (o.abbrechen?.()) throw new Error(`${job.art} ${von}..${bis} abgebrochen auf Seite ${page}`);
      const teilNr = Math.floor((page - 1) / FI_BULK_SEITEN_JE_TEIL) + 1;
      const teilEnde = page % FI_BULK_SEITEN_JE_TEIL === 0;
      if (job.art === "fi_bulk" && schonVerbucht.has(teilNr) && gesamt >= 0) {
        // Verbuchtes Buendel: Seiten nicht laden; am Ende der Scheibe aufhoeren.
        if (page * FI_SEITE >= gesamt) break;
        continue;
      }
      await fi.takt.warten();
      const r = await fi.prh.seite(von, bis, page);
      basis.abfragen++;
      seiten++;
      if (r.gesperrt) return { ...basis, gesperrt: true };
      gesamt = r.gesamt;
      if (!(job.art === "fi_bulk" && schonVerbucht.has(teilNr))) {
        for (const c of r.firmen) {
          const t = companyZuTreffer(c);
          if (t) {
            if (job.art === "fi_bulk") puffer.push(t);
            else alle.push(t);
          }
        }
      }
      const ende = r.firmen.length < FI_SEITE || page * FI_SEITE >= gesamt;
      if (job.art === "fi_bulk" && (teilEnde || ende) && puffer.length > 0) {
        await fi.teilergebnis(job.id, teilNr, puffer);
        gemeldet++;
        puffer = [];
        if (FI_BULK_PAUSE_MS > 0 && !ende) await new Promise((res) => setTimeout(res, FI_BULK_PAUSE_MS));
      }
      if (ende) break;
    }
    if (job.art === "fi_bulk") {
      log(`fi_bulk ${von}..${bis}: ${Math.max(0, gesamt)} Firmen, ${seiten} Seiten geladen, ${gemeldet} Buendel gemeldet`);
      return { ...basis, fiBulk: { von, bis, gesamt: Math.max(0, gesamt), zeilen: seiten * FI_SEITE, teilergebnisse: gemeldet } };
    }
    log(`fi_neu ${von}: ${alle.length} neue Firmen`);
    return { ...basis, trefferFi: alle };
  }

  // fi_refresh: Firma je Pool-Firma (Stammdaten + strukturierter Inhalt ohne Personen).
  const p = job.payload as unknown as FiFirmenPayload;
  const trefferFi: TrefferFi[] = [];
  for (const f of p.firmen) {
    if (o.abbrechen?.()) break;
    const businessId = f.businessId || businessIdAusCompanyIdFi(f.companyId);
    if (!businessId) continue;
    await fi.takt.warten();
    const r = await fi.prh.firma(businessId);
    basis.abfragen++;
    if (r.gesperrt) return { ...basis, gesperrt: true, trefferFi };
    if (!r.firma) continue;
    const t = companyZuTreffer(r.firma, true);
    if (t) trefferFi.push(t);
  }
  log(`fi_refresh (${p.grund ?? "?"}): ${basis.abfragen} Abfragen, ${trefferFi.length} Treffer`);
  return { ...basis, trefferFi };
}

/**
 * Takt-Slots nehmen und dabei den Treiber am Leben halten (Lebenszeichen alle 10 s).
 * false: die Pflege soll zuruecktreten (siehe TaktSchnittstelle).
 */
async function warteTakt(o: AusfuehrungsOptionen, konto: Abfragekonto, slots: number, zuEnde = false): Promise<boolean> {
  const zeiger = o.portal.lebenszeichen ? setInterval(() => void o.portal.lebenszeichen?.(), 10_000) : null;
  zeiger?.unref?.();
  try {
    for (let i = 0; i < slots; i++) if (!(await konto.warten({ zuEnde }))) return false;
    return true;
  } finally {
    if (zeiger) clearInterval(zeiger);
  }
}


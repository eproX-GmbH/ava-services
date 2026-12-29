// Worker-Schleife: Job leasen, ausfuehren, melden. Laeuft, bis stop()
// gerufen wird. Bei Portal-Sperre eine Stunde Pause; ohne Jobs Wartezeit.

import { GatewayClient, type Job, type JobArt } from "./gateway-client";
import { fuehreJobAus, MAX_ABFRAGEN_JE_JOB, Zurueckgestellt, type AtSchnittstelle, type InsolvenzSchnittstelle, type PortalSchnittstelle, type UkSchnittstelle, type NoSchnittstelle, type FiSchnittstelle, ChSchnittstelle } from "./jobs";
import type { PortalBuch } from "./portal-buch";
import { GemeinsamerTakt, Taktgeber } from "./takt";

export type WorkerOptionen = {
  workerId: string;
  workerArt: "desktop" | "betreiber";
  gateway: GatewayClient;
  portal: () => Promise<PortalSchnittstelle & { schliessen(): Promise<void>; belegtePfade?(): string[] }>;
  /** Insolvenzportal (I3); ohne Angabe werden insolvenz-Jobs nicht geleast. */
  insolvenz?: () => Promise<InsolvenzSchnittstelle & { schliessen(): Promise<void>; belegtePfade?(): string[] }>;
  /** Oesterreich (JSON, kein Browser); ohne Angabe werden at_*-Jobs nicht geleast. */
  at?: AtSchnittstelle;
  /** UK (Companies House, kein Browser); `teilergebnis` wird vom Worker an das Gateway gebunden. */
  uk?: Omit<UkSchnittstelle, "teilergebnis">;
  /** Schweiz (Zefix, LINDAS); Teilergebnis fuellt der Worker. */
  ch?: Omit<ChSchnittstelle, "teilergebnis">;
  /** Norwegen (Brreg, kein Browser); ohne Angabe werden no_*-Jobs nicht geleast. */
  no?: Omit<NoSchnittstelle, "teilergebnis">;
  /** Finnland (PRH, kein Browser); ohne Angabe werden fi_*-Jobs nicht geleast. */
  fi?: Omit<FiSchnittstelle, "teilergebnis">;
  abfragenJeStunde?: number;
  /**
   * Desktop: gemeinsames Abfragebuch mit den Importen dieses Rechners. Dann zaehlt die Pflege ihre
   * Abfragen an handelsregister.de dort, bleibt unter ihrem Anteil und pausiert, solange Importe
   * das Portal brauchen. Ohne Angabe (Server) zaehlt der Worker wie bisher fuer sich.
   */
  portalBuch?: PortalBuch;
  arten?: JobArt[];
  leerlaufMs?: number;
  /** So oft schaut eine Pause wegen Importen nach, ob es weitergeht (Tests: kuerzer). */
  pauseBlickMs?: number;
  log?: (zeile: string) => void;
  /** Soll gerade pausiert werden (Chat aktiv, Akku, Nutzer will nicht)? */
  pausiert?: () => boolean;
  onJob?: (job: Job, ergebnis: Record<string, unknown>) => void;
  /**
   * Nach jedem Job: liegengebliebene Browser beenden (waisen.ts, raeumeLecks). Bekommt die
   * Profil-/Download-Pfade der noch offenen Portale, die bleiben muessen.
   */
  lecksRaeumen?: (offenePfade: string[]) => Promise<unknown>;
  /** Wird bei jeder Zustandsaenderung gerufen (Desktop: Statuskarte). */
  onZustand?: (zustand: WorkerStatus) => void;
  /** refresh: strukturierten Registerinhalt mitladen (Portal muss mit siDownloads geoeffnet sein). */
  si?: boolean;
  /** refresh: ohne SI den chronologischen Abdruck lesen (Default an). */
  cd?: boolean;
};

export type WorkerStatus = {
  laeuft: boolean;
  aktuellerJob: Job | null;
  jobsErledigt: number;
  abfragenLetzteStunde: number;
  gesperrtBis: string | null;
  letzterFehler: string | null;
  /**
   * Nur mit Abfragebuch: "import" = Importe brauchen das Portal, "platz" = der Anteil der Pflege an
   * der Stunde ist aufgebraucht. null = arbeitet oder wartet auf Auftraege.
   */
  wartetAuf: "import" | "platz" | null;
};

/** So lange darf ein Auftrag im Takt dauern, damit er in die Lease (20 Min.) passt. */
const JOB_DAUER_MAX_MS = 16 * 60_000;
/** Auftraege, die an handelsregister.de fragen und damit ins Abfragebuch zaehlen. */
const REGISTERPORTAL_ARTEN: readonly JobArt[] = ["front", "bekanntmachungen", "refresh"];
/** Auftraege mit Browser: treten zurueck, solange Importe laufen. Die uebrigen sind leicht und laufen aus. */
const BROWSER_ARTEN: readonly JobArt[] = [...REGISTERPORTAL_ARTEN, "insolvenz"];

const portalFehlt: PortalSchnittstelle = {
  suche: async () => {
    throw new Error("Registerportal nicht geoeffnet");
  },
  bekanntmachungenText: async () => {
    throw new Error("Registerportal nicht geoeffnet");
  },
};

export class RegisterWorker {
  private stopSignal = false;
  private laufPromise: Promise<void> | null = null;
  /** Eigener Takt: ohne Abfragebuch fuer alles, mit Abfragebuch nur noch fuer das Insolvenzportal. */
  private readonly takt: Taktgeber;
  private readonly gemeinsam: GemeinsamerTakt | null;
  private readonly log: (z: string) => void;
  private status: WorkerStatus = { laeuft: false, aktuellerJob: null, jobsErledigt: 0, abfragenLetzteStunde: 0, gesperrtBis: null, letzterFehler: null, wartetAuf: null };

  constructor(private readonly o: WorkerOptionen) {
    this.takt = new Taktgeber(o.abfragenJeStunde ?? 60);
    this.gemeinsam = o.portalBuch ? new GemeinsamerTakt(o.portalBuch, { beenden: () => this.stopSignal }) : null;
    this.log = o.log ?? (() => {});
  }

  zustand(): WorkerStatus {
    return { ...this.status, abfragenLetzteStunde: this.takt.verbraucht() + (this.gemeinsam?.verbraucht() ?? 0) };
  }

  /** Warum die Pflege das Registerportal gerade in Ruhe laesst (nur mit Abfragebuch). */
  private zurueckhaltung(g: GemeinsamerTakt | null): WorkerStatus["wartetAuf"] {
    if (!g) return null;
    if (g.importAktiv()) return "import";
    return g.dauerFuer(MAX_ABFRAGEN_JE_JOB) > JOB_DAUER_MAX_MS ? "platz" : null;
  }

  private melde(): void {
    try {
      this.o.onZustand?.(this.zustand());
    } catch {
      /* Zuhoerer-Fehler nicht in die Schleife tragen */
    }
  }

  start(): void {
    if (this.laufPromise) return;
    this.stopSignal = false;
    this.status.laeuft = true;
    this.melde();
    this.laufPromise = this.schleife().finally(() => {
      this.status.laeuft = false;
      this.laufPromise = null;
      this.melde();
    });
  }

  async stop(): Promise<void> {
    this.stopSignal = true;
    await this.laufPromise;
  }

  private async schleife(): Promise<void> {
    let portal: (PortalSchnittstelle & { schliessen(): Promise<void>; belegtePfade?(): string[] }) | null = null;
    let insolvenz: (InsolvenzSchnittstelle & { schliessen(): Promise<void>; belegtePfade?(): string[] }) | null = null;
    // Ohne ausdrueckliche Arten: alles, was dieser Worker bedienen kann.
    const arten =
      this.o.arten ??
      ([
        "front",
        "bekanntmachungen",
        "refresh",
        ...(this.o.insolvenz ? (["insolvenz"] as JobArt[]) : []),
        ...(this.o.at ? (["at_front", "at_refresh", "at_insolvenz"] as JobArt[]) : []),
        ...(this.o.uk ? (["uk_bulk", "uk_refresh", "uk_insolvenz"] as JobArt[]) : []),
        ...(this.o.ch ? (["ch_bulk", "ch_sogc", "ch_refresh"] as JobArt[]) : []),
        ...(this.o.no ? (["no_bulk", "no_oppdatering", "no_refresh"] as JobArt[]) : []),
        ...(this.o.fi ? (["fi_bulk", "fi_neu", "fi_refresh"] as JobArt[]) : []),
      ] as JobArt[]);
    try {
      while (!this.stopSignal) {
        if (this.o.pausiert?.() || (this.status.gesperrtBis && Date.parse(this.status.gesperrtBis) > Date.now())) {
          await this.warte(30_000);
          continue;
        }
        // Nicht beschreibbares Buch: der Worker zaehlt fuer sich weiter, statt stehenzubleiben.
        const gemeinsam = this.gemeinsam?.nutzbar() ? this.gemeinsam : null;
        const wartetAuf = this.zurueckhaltung(gemeinsam);
        if (wartetAuf !== this.status.wartetAuf) {
          this.status.wartetAuf = wartetAuf;
          if (wartetAuf) this.log(wartetAuf === "import" ? "Pause: Importe brauchen das Registerportal" : "Pause: Anteil der Pflege an dieser Stunde ist aufgebraucht");
          else this.log("weiter nach Pause");
          this.melde();
        }
        // Ist nur der Anteil am Registerportal aufgebraucht, gehen andere Quellen weiter.
        const jetztArten = wartetAuf === "platz" ? arten.filter((a) => !REGISTERPORTAL_ARTEN.includes(a)) : arten;
        if (wartetAuf === "import" || jetztArten.length === 0) {
          // Waehrend der Pause keinen Browser offen halten: Die Importe starten ihren eigenen.
          if (portal) await portal.schliessen();
          portal = null;
          const ip = insolvenz as (InsolvenzSchnittstelle & { schliessen(): Promise<void> }) | null;
          if (ip) await ip.schliessen();
          insolvenz = null;
          await this.warte(this.o.pauseBlickMs ?? 30_000);
          continue;
        }
        let job: Job | null = null;
        try {
          job = await this.o.gateway.lease(this.o.workerId, this.o.workerArt, jetztArten);
        } catch (err) {
          this.status.letzterFehler = String(err instanceof Error ? err.message : err);
          this.log(`lease fehlgeschlagen: ${this.status.letzterFehler}`);
          await this.warte(60_000);
          continue;
        }
        if (!job) {
          await this.warte(wartetAuf ? (this.o.pauseBlickMs ?? 60_000) : (this.o.leerlaufMs ?? 5 * 60_000));
          continue;
        }
        const art = job.art;
        this.status.aktuellerJob = job;
        this.melde();
        this.log(`job ${job.id} ${job.art} ${job.schluessel}`);
        try {
          // Oesterreich-Jobs brauchen keinen Browser; das Registerportal nur bei Bedarf oeffnen.
          if (!job.art.startsWith("at_") && !job.art.startsWith("uk_") && !job.art.startsWith("ch_")) portal ??= await this.o.portal();
          const ergebnis = await fuehreJobAus(job, {
            workerId: this.o.workerId,
            portal: portal ?? portalFehlt,
            at: this.o.at,
            uk: this.o.uk
              ? {
                  ...this.o.uk,
                  teilergebnis: async (jobId, teil, trefferUk) => {
                    await this.o.gateway.teilergebnis(jobId, { workerId: this.o.workerId, teil, trefferUk });
                  },
                }
              : undefined,
            ch: this.o.ch
              ? {
                  ...this.o.ch,
                  teilergebnis: async (jobId, teil, trefferCh) => {
                    await this.o.gateway.teilergebnis(jobId, { workerId: this.o.workerId, teil, trefferCh });
                  },
                }
              : undefined,
            no: this.o.no
              ? {
                  ...this.o.no,
                  teilergebnis: async (jobId, teil, trefferNo) => {
                    await this.o.gateway.teilergebnis(jobId, { workerId: this.o.workerId, teil, trefferNo });
                  },
                }
              : undefined,
            fi: this.o.fi
              ? {
                  ...this.o.fi,
                  teilergebnis: async (jobId, teil, trefferFi) => {
                    await this.o.gateway.teilergebnis(jobId, { workerId: this.o.workerId, teil, trefferFi });
                  },
                }
              : undefined,
            insolvenz: this.o.insolvenz
              ? async () => {
                  insolvenz ??= await this.o.insolvenz!(); // eslint-disable-line @typescript-eslint/no-non-null-assertion
                  return insolvenz;
                }
              : undefined,
            // Das Insolvenzportal ist ein anderes Portal und zaehlt nicht ins Abfragebuch.
            takt: gemeinsam && job.art !== "insolvenz" ? gemeinsam : this.takt,
            maxAbfragenJeJob: MAX_ABFRAGEN_JE_JOB,
            si: this.o.si === true,
            cd: this.o.cd !== false,
            log: this.log,
            abbrechen: () => this.stopSignal || Boolean(this.o.pausiert?.()) || (BROWSER_ARTEN.includes(art) && gemeinsam?.importAktiv() === true),
          });
          const antwort = await this.o.gateway.ergebnis(job.id, ergebnis);
          this.status.jobsErledigt++;
          this.status.letzterFehler = null;
          this.o.onJob?.(job, antwort);
          if (ergebnis.gesperrt) {
            this.status.gesperrtBis = new Date(Date.now() + 3_600_000).toISOString();
            this.log("Portal gesperrt, eine Stunde Pause");
            if (portal) await portal.schliessen();
            portal = null;
          }
        } catch (err) {
          const grund = err instanceof Error ? err.message : String(err);
          const zurueck = err instanceof Zurueckgestellt;
          if (!zurueck) this.status.letzterFehler = grund;
          this.log(zurueck ? `job ${job.id} ${grund}` : `job ${job.id} fehlgeschlagen: ${grund}`);
          try {
            await this.o.gateway.fehler(job.id, this.o.workerId, grund);
          } catch {
            /* Lease laeuft aus */
          }
          if (zurueck) continue;
          // Browser neu starten, falls er haengt.
          if (portal) {
            await portal.schliessen();
            portal = null;
          }
          const ip = insolvenz as (InsolvenzSchnittstelle & { schliessen(): Promise<void> }) | null;
          if (ip) {
            await ip.schliessen();
            insolvenz = null;
          }
          await this.warte(30_000);
        } finally {
          this.status.aktuellerJob = null;
          this.melde();
          // Zwischen zwei Jobs gehoert jeder eigene Browser zu einem offenen Portal, sonst ist er
          // ein Leck (Befund 2026-11-25: 10 chromedriver am lebenden Worker, Speicher voll).
          const ip = insolvenz as (InsolvenzSchnittstelle & { belegtePfade?(): string[] }) | null;
          const offen = [...(portal?.belegtePfade?.() ?? []), ...(ip?.belegtePfade?.() ?? [])];
          await this.o.lecksRaeumen?.(offen).catch((err) => this.log(`Leck-Wache fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`));
        }
      }
    } finally {
      if (portal) await portal.schliessen();
      const ip = insolvenz as (InsolvenzSchnittstelle & { schliessen(): Promise<void> }) | null;
      if (ip) await ip.schliessen();
    }
  }

  private warte(ms: number): Promise<void> {
    return new Promise((r) => {
      const t = setInterval(() => {
        if (this.stopSignal) {
          clearInterval(t);
          r();
        }
      }, 500);
      setTimeout(() => {
        clearInterval(t);
        r();
      }, ms);
    });
  }
}

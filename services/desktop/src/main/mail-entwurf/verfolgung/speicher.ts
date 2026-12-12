// Speicher der Verfolgung (docs/PLAN_KONTAKTSTRECKE.md, KS4), lokal im Kontobereich:
//
//   userData/mail-entwurf/verfolgung/entwuerfe.json   was AVA abgelegt hat (je Entwurf Hash
//                                                     der Message-ID, Kennung, Empfaenger,
//                                                     Betreff, Bezug, Zustand)
//   userData/mail-entwurf/verfolgung/stand.json       Fortschritt je Ordner, erkannte, noch
//                                                     nicht weitergegebene Ereignisse, was
//                                                     schon gemeldet ist, letzter Lauf
//
// Atomar geschrieben wie der Heute-Speicher (tmp + rename), beim Laden mit yup
// geprueft. Mailtexte stehen hier nie. Enthaelt Personenbezug und liegt deshalb im
// Kontobereich, der bei Zuruecksetzen und Konto-Loeschung mit entfernt wird.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as yup from "yup";
import { paths } from "../../../core/platform";
import { ANTWORT_KLASSEN } from "../../../shared/kontaktstrecke-types";
import { ENTWURF_ZUSTAENDE, type EntwurfBezug, type EntwurfZustand, type VerfolgungEreignis, type VerfolgungZahlen } from "../../../shared/mail-verfolgung";
import { adresseNormal, idHash } from "./kennung";

const TAG_MS = 86_400_000;
/** So lange bleibt ein Entwurf (und der Vermerk „schon gemeldet“) gespeichert. */
export const AUFBEWAHREN_TAGE = 400;
/** Mehr unzugestellte Ereignisse heben wir nicht auf; die aeltesten fallen dann weg. */
const AUSSTEHEND_MAX = 1000;

export type OrdnerRolle = "gesendet" | "eingang";

export interface VerfolgterEntwurf {
  /** Neutrale Kennung aus der Kopfzeile. */
  ref: string;
  /** Hash der Message-ID des Entwurfs. */
  idHash: string;
  /** Hashes der Message-IDs der gesendeten Fassung (Mailprogramme vergeben beim Senden oft eine neue). */
  gesendetHashes: string[];
  /** Empfaenger, klein geschrieben. */
  an: string[];
  betreff: string;
  companyId?: string;
  personId?: string;
  leadId?: string;
  stufe?: string;
  abgelegtAm: string;
  zustand: EntwurfZustand;
  gesendetAm?: string;
  beantwortetAm?: string;
  unzustellbarAm?: string;
}

export interface OrdnerFortschritt {
  pfad: string;
  uidValidity: string;
  letzteUid: number;
}

interface StandDatei {
  version: 1;
  /** Fortschritt gilt nur fuer dieses Konto. */
  konto: string | null;
  ordner: Partial<Record<OrdnerRolle, OrdnerFortschritt>>;
  ausstehend: VerfolgungEreignis[];
  /** Schluessel eines Ereignisses → ISO, wann es weitergegeben wurde. */
  gemeldet: Record<string, string>;
  letzterLauf: string | null;
  letzterErfolg: string | null;
  letzterFehler: string | null;
}

const kurz = (max: number) => yup.string().trim().max(max);

const ENTWURF_SCHEMA: yup.ObjectSchema<VerfolgterEntwurf> = yup
  .object({
    ref: kurz(80).required(),
    idHash: kurz(80).required(),
    gesendetHashes: yup.array().of(kurz(80).required()).max(20).default([]),
    an: yup.array().of(kurz(254).required()).max(50).default([]),
    betreff: yup.string().max(1000).default(""),
    companyId: kurz(200).optional(),
    personId: kurz(200).optional(),
    leadId: kurz(200).optional(),
    stufe: kurz(80).optional(),
    abgelegtAm: kurz(40).required(),
    zustand: yup.mixed<EntwurfZustand>().oneOf([...ENTWURF_ZUSTAENDE]).required(),
    gesendetAm: kurz(40).optional(),
    beantwortetAm: kurz(40).optional(),
    unzustellbarAm: kurz(40).optional(),
  })
  .noUnknown(true);

const EREIGNIS_SCHEMA: yup.ObjectSchema<VerfolgungEreignis> = yup
  .object({
    art: yup.mixed<VerfolgungEreignis["art"]>().oneOf(["gesendet", "antwort", "ruecklaeufer", "linkedin_angenommen", "linkedin_kommentar"]).required(),
    zeitpunkt: kurz(40).required(),
    belegHash: kurz(80).required(),
    email: kurz(254).optional(),
    companyId: kurz(200).optional(),
    personId: kurz(200).optional(),
    leadId: kurz(200).optional(),
    stufe: kurz(80).optional(),
    klasse: yup.mixed<NonNullable<VerfolgungEreignis["klasse"]>>().oneOf([...ANTWORT_KLASSEN]).optional(),
    begruendung: yup.string().max(400).optional(),
    wiedervorlage: kurz(10).optional(),
    grund: yup.string().max(400).optional(),
    person: yup.string().max(200).optional(),
    profilUrl: yup.string().max(500).optional(),
    beitragUrl: yup.string().max(500).optional(),
    auszug: yup.string().max(400).optional(),
  })
  .noUnknown(true);

const FORTSCHRITT_SCHEMA: yup.ObjectSchema<OrdnerFortschritt> = yup
  .object({
    pfad: yup.string().max(500).required(),
    uidValidity: kurz(40).required(),
    letzteUid: yup.number().integer().min(0).required(),
  })
  .noUnknown(true);

/** Prueft eine Liste Eintrag fuer Eintrag; ein kaputter Eintrag verwirft nicht alle. */
function gueltige<T>(roh: unknown, schema: yup.Schema<T>): T[] {
  if (!Array.isArray(roh)) return [];
  const aus: T[] = [];
  for (const r of roh) {
    try {
      aus.push(schema.validateSync(r, { stripUnknown: true }) as T);
    } catch {
      /* Eintrag verwerfen */
    }
  }
  return aus;
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.length <= 2000 ? v : null;
}

function jsonLesen(pfad: string): unknown {
  try {
    if (!existsSync(pfad)) return null;
    return JSON.parse(readFileSync(pfad, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** Eindeutig je Ereignis: Art, Beleg und (bei mehreren Empfaengern eines Zustellberichts) die Adresse. */
export function ereignisSchluessel(e: Pick<VerfolgungEreignis, "art" | "belegHash" | "email">): string {
  return `${e.art}:${e.belegHash}:${e.email ?? ""}`;
}

function ohneLeere<T extends object>(o: T): T {
  const aus = {} as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") aus[k] = v;
  return aus as T;
}

export class VerfolgungSpeicher {
  private readonly pfadEntwuerfe: string;
  private readonly pfadStand: string;
  private liste: VerfolgterEntwurf[] | null = null;
  private standDaten: StandDatei | null = null;
  private schmutzigEntwuerfe = false;
  private schmutzigStand = false;
  private imStapel = 0;

  constructor(private readonly dir: string) {
    this.pfadEntwuerfe = join(dir, "entwuerfe.json");
    this.pfadStand = join(dir, "stand.json");
  }

  // ---- Laden und Schreiben -------------------------------------------------------

  private entwuerfeLaden(): VerfolgterEntwurf[] {
    if (this.liste) return this.liste;
    const roh = jsonLesen(this.pfadEntwuerfe) as { entwuerfe?: unknown } | null;
    this.liste = gueltige(roh?.entwuerfe, ENTWURF_SCHEMA);
    return this.liste;
  }

  private standLaden(): StandDatei {
    if (this.standDaten) return this.standDaten;
    const roh = (jsonLesen(this.pfadStand) ?? {}) as Record<string, unknown>;
    const ordner: StandDatei["ordner"] = {};
    const o = (roh.ordner ?? {}) as Record<string, unknown>;
    for (const rolle of ["gesendet", "eingang"] as const) {
      try {
        if (o[rolle]) ordner[rolle] = FORTSCHRITT_SCHEMA.validateSync(o[rolle], { stripUnknown: true });
      } catch {
        /* Fortschritt verwerfen: der naechste Lauf beginnt wie ein erster */
      }
    }
    const gemeldet: Record<string, string> = {};
    if (roh.gemeldet && typeof roh.gemeldet === "object") {
      for (const [k, v] of Object.entries(roh.gemeldet as Record<string, unknown>)) {
        if (typeof v === "string" && k.length <= 400 && v.length <= 40) gemeldet[k] = v;
      }
    }
    this.standDaten = {
      version: 1,
      konto: text(roh.konto),
      ordner,
      ausstehend: gueltige(roh.ausstehend, EREIGNIS_SCHEMA),
      gemeldet,
      letzterLauf: text(roh.letzterLauf),
      letzterErfolg: text(roh.letzterErfolg),
      letzterFehler: text(roh.letzterFehler),
    };
    return this.standDaten;
  }

  private atomar(pfad: string, daten: unknown): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${pfad}.tmp`;
    writeFileSync(tmp, JSON.stringify(daten), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, pfad);
  }

  /**
   * Erst die Entwuerfe, dann der Stand: Bricht es dazwischen ab, liest der naechste
   * Lauf dieselben Mails noch einmal und kommt zum selben Ergebnis.
   */
  private sichern(): void {
    if (this.imStapel > 0) return;
    if (this.schmutzigEntwuerfe && this.liste) {
      this.atomar(this.pfadEntwuerfe, { version: 1, entwuerfe: this.liste });
      this.schmutzigEntwuerfe = false;
    }
    if (this.schmutzigStand && this.standDaten) {
      this.atomar(this.pfadStand, this.standDaten);
      this.schmutzigStand = false;
    }
  }

  /** Mehrere Aenderungen zusammen schreiben. */
  stapel<T>(fn: () => T): T {
    this.imStapel += 1;
    try {
      return fn();
    } finally {
      this.imStapel -= 1;
      this.sichern();
    }
  }

  // ---- Entwuerfe -----------------------------------------------------------------

  entwuerfe(): readonly VerfolgterEntwurf[] {
    return this.entwuerfeLaden();
  }

  entwurfMerken(e: { messageId: string; ref: string; an: string[]; betreff: string; bezug?: EntwurfBezug | null }, jetzt: Date = new Date()): VerfolgterEntwurf {
    const liste = this.entwuerfeLaden();
    const b = e.bezug ?? {};
    const eintrag: VerfolgterEntwurf = ohneLeere({
      ref: e.ref,
      idHash: idHash(e.messageId),
      gesendetHashes: [],
      an: [...new Set(e.an.map(adresseNormal).filter(Boolean))],
      betreff: e.betreff.slice(0, 1000),
      companyId: b.companyId?.trim() || undefined,
      personId: b.personId?.trim() || undefined,
      leadId: b.leadId?.trim() || undefined,
      stufe: b.stufe?.trim() || undefined,
      abgelegtAm: jetzt.toISOString(),
      zustand: "abgelegt" as const,
    });
    // ohneLeere wuerde leere Listen behalten, aber einen leeren Betreff streichen.
    eintrag.betreff = e.betreff.slice(0, 1000);
    liste.push(eintrag);
    this.schmutzigEntwuerfe = true;
    this.sichern();
    return eintrag;
  }

  entwurfAendern(ref: string, patch: Partial<Pick<VerfolgterEntwurf, "zustand" | "gesendetAm" | "beantwortetAm" | "unzustellbarAm">> & { gesendetHash?: string }): void {
    const e = this.entwuerfeLaden().find((x) => x.ref === ref);
    if (!e) return;
    if (patch.zustand) e.zustand = patch.zustand;
    if (patch.gesendetAm) e.gesendetAm = patch.gesendetAm;
    if (patch.beantwortetAm) e.beantwortetAm = patch.beantwortetAm;
    if (patch.unzustellbarAm) e.unzustellbarAm = patch.unzustellbarAm;
    if (patch.gesendetHash && patch.gesendetHash !== e.idHash && !e.gesendetHashes.includes(patch.gesendetHash)) {
      e.gesendetHashes = [...e.gesendetHashes, patch.gesendetHash].slice(-20);
    }
    this.schmutzigEntwuerfe = true;
    this.sichern();
  }

  zahlen(): VerfolgungZahlen {
    const liste = this.entwuerfeLaden();
    const n = (z: EntwurfZustand) => liste.filter((e) => e.zustand === z).length;
    return { verfolgt: liste.length, offen: n("abgelegt"), gesendet: n("gesendet"), beantwortet: n("beantwortet"), unzustellbar: n("unzustellbar"), ausstehend: this.standLaden().ausstehend.length };
  }

  // ---- Fortschritt ---------------------------------------------------------------

  /**
   * Bindet den Fortschritt an das Konto. Ein anderes Konto beginnt von vorn
   * (erster Lauf, hoechstens 14 Tage zurueck).
   */
  kontoSetzen(konto: string): void {
    const s = this.standLaden();
    if (s.konto === konto) return;
    s.konto = konto;
    s.ordner = {};
    this.schmutzigStand = true;
    this.sichern();
  }

  fortschritt(rolle: OrdnerRolle): OrdnerFortschritt | null {
    return this.standLaden().ordner[rolle] ?? null;
  }

  fortschrittSetzen(rolle: OrdnerRolle, f: OrdnerFortschritt): void {
    this.standLaden().ordner[rolle] = { ...f };
    this.schmutzigStand = true;
    this.sichern();
  }

  /** Nach dem Ausschalten: ein spaeteres Einschalten beginnt wieder wie ein erster Lauf. */
  fortschrittVergessen(): void {
    const s = this.standLaden();
    if (Object.keys(s.ordner).length === 0) return;
    s.ordner = {};
    this.schmutzigStand = true;
    this.sichern();
  }

  // ---- Ereignisse ----------------------------------------------------------------

  ausstehend(): readonly VerfolgungEreignis[] {
    return this.standLaden().ausstehend;
  }

  /** true, wenn das Ereignis schon weitergegeben ist oder schon wartet. */
  bekannt(e: Pick<VerfolgungEreignis, "art" | "belegHash" | "email">): boolean {
    const s = this.standLaden();
    const k = ereignisSchluessel(e);
    return k in s.gemeldet || s.ausstehend.some((x) => ereignisSchluessel(x) === k);
  }

  /** Merkt ein erkanntes Ereignis zur Weitergabe vor. false = war schon bekannt. */
  ereignisVormerken(e: VerfolgungEreignis): boolean {
    if (this.bekannt(e)) return false;
    const s = this.standLaden();
    s.ausstehend.push(ohneLeere(e));
    if (s.ausstehend.length > AUSSTEHEND_MAX) s.ausstehend.splice(0, s.ausstehend.length - AUSSTEHEND_MAX);
    this.schmutzigStand = true;
    this.sichern();
    return true;
  }

  /** Erst nach erfolgreicher Weitergabe aufrufen. */
  alsGemeldet(e: VerfolgungEreignis, jetzt: Date = new Date()): void {
    const s = this.standLaden();
    const k = ereignisSchluessel(e);
    s.ausstehend = s.ausstehend.filter((x) => ereignisSchluessel(x) !== k);
    s.gemeldet[k] = jetzt.toISOString();
    this.schmutzigStand = true;
    this.sichern();
  }

  // ---- Lauf ----------------------------------------------------------------------

  lauf(): Pick<StandDatei, "letzterLauf" | "letzterErfolg" | "letzterFehler"> {
    const s = this.standLaden();
    return { letzterLauf: s.letzterLauf, letzterErfolg: s.letzterErfolg, letzterFehler: s.letzterFehler };
  }

  laufMerken(r: { fehler?: string | null }, jetzt: Date = new Date()): void {
    const s = this.standLaden();
    s.letzterLauf = jetzt.toISOString();
    if (r.fehler) s.letzterFehler = r.fehler.slice(0, 500);
    else {
      s.letzterErfolg = s.letzterLauf;
      s.letzterFehler = null;
    }
    this.schmutzigStand = true;
    this.sichern();
  }

  /** Entfernt, was aelter ist als die Aufbewahrung. */
  aufraeumen(jetzt: Date = new Date()): void {
    const grenze = jetzt.getTime() - AUFBEWAHREN_TAGE * TAG_MS;
    const alt = (iso: string) => {
      const t = Date.parse(iso);
      return Number.isFinite(t) && t < grenze;
    };
    const liste = this.entwuerfeLaden();
    const bleibt = liste.filter((e) => !alt(e.abgelegtAm));
    if (bleibt.length !== liste.length) {
      this.liste = bleibt;
      this.schmutzigEntwuerfe = true;
    }
    const s = this.standLaden();
    for (const [k, v] of Object.entries(s.gemeldet)) {
      if (alt(v)) {
        delete s.gemeldet[k];
        this.schmutzigStand = true;
      }
    }
    const offen = s.ausstehend.filter((e) => !alt(e.zeitpunkt));
    if (offen.length !== s.ausstehend.length) {
      s.ausstehend = offen;
      this.schmutzigStand = true;
    }
    this.sichern();
  }
}

const jeOrdner = new Map<string, VerfolgungSpeicher>();

/** Der Speicher des angemeldeten Kontos (eine Instanz je Ordner, damit Werkzeuge und Dienst dieselbe sehen). */
export function verfolgungSpeicher(): VerfolgungSpeicher {
  const dir = join(paths().get("userData"), "mail-entwurf", "verfolgung");
  let s = jeOrdner.get(dir);
  if (!s) {
    s = new VerfolgungSpeicher(dir);
    jeOrdner.set(dir, s);
  }
  return s;
}

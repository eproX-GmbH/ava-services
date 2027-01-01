// Verfolgung im Entwurfs-Postfach (docs/PLAN_KONTAKTSTRECKE.md, KS4): Dienst mit Takt.
//
// Liest im eingestellten Abstand (Standard 15 Minuten, 5 bis 120) eng begrenzt im
// Entwurfs-Postfach und meldet, was aus AVAs Entwuerfen geworden ist:
//   gesendet       eine Mail im Gesendet-Ordner gehoert zu einem abgelegten Entwurf
//   antwort        eine Antwort darauf, eingeordnet in eine der Antwortklassen
//   ruecklaeufer   ein Zustellbericht meldet die Adresse als unzustellbar
//   linkedin_*     Benachrichtigung von LinkedIn (nur wenn zugeschaltet)
//
// Das Postfach bleibt Entwurfs-Postfach: Der Dienst sendet nie, antwortet nie und
// aendert nichts im Postfach. Er ist Opt-in je Konto (einstellung.ts) und bei
// Microsoft 365 nicht verfuegbar.
//
// Ein Ereignis gilt erst als erledigt, wenn `onEreignis` ohne Fehler zurueckkommt.
// Bis dahin steht es im Speicher und wird beim naechsten Takt erneut uebergeben
// (mindestens einmal; der Empfaenger sollte ueber art + belegHash + email
// doppelte Zustellung erkennen).
//
// Start und Stopp: start() setzt nur den Zeitgeber, stop() loescht ihn, bricht einen
// laufenden Durchgang ab und schliesst die offene Verbindung. Fuer den Worker-Modus
// so anmelden wie die anderen Dienste (anhalten: stop, anlaufen: start).

import type { PostfachStand } from "../../../shared/mail-entwurf";
import type { VerfolgungEreignis, VerfolgungLauf, VerfolgungStand } from "../../../shared/mail-verfolgung";
import { postfachStand } from "../postfach";
import { antwortEinordnen, type ModellAufruf } from "./einordnung";
import { taktBegrenzen, verfolgungEinstellungen, verfolgungVerfuegbar, type VerfolgungEinstellungen } from "./einstellung";
import { adresseNormal, ersatzHash, idHash } from "./kennung";
import { linkedinLesen } from "./linkedin";
import { kopfLesen, mailLesen, type Kopf } from "./mail-lesen";
import { imapVerfolgungPostfach, type KopfAbruf, type KopfAntwort, type VerfolgungPostfach, type VerfolgungPostfachFabrik } from "./postfach-lesen";
import { verfolgungSpeicher, type OrdnerRolle, type VerfolgterEntwurf, type VerfolgungSpeicher } from "./speicher";
import { bezugVon, eingangEinordnen, EntwurfIndex, gesendetZuordnen, type EingangWahl } from "./zuordnung";
import { zustellberichtLesen } from "./zustellbericht";

export interface VerfolgungDeps {
  /** Empfaenger der Ereignisse. Wirft er, bleibt das Ereignis vorgemerkt und kommt beim naechsten Takt wieder. */
  onEreignis: (e: VerfolgungEreignis) => Promise<void>;
  /** Zugang zum Entwurfs-Postfach (nur lesen). Standard: IMAP mit den gespeicherten Zugangsdaten. */
  postfach?: VerfolgungPostfachFabrik;
  /** KI-Modell des Nutzers fuer die Einordnung von Antworten. Fehlt es oder liefert es null, gilt „unklar“. */
  modell?: ModellAufruf | null;
  /** So oft wird eine Antwort dem Modell vorgelegt (Standard 2). */
  modellVersuche?: number;
  /** false = Takt auslassen (nicht angemeldet, Worker-Modus). */
  aktiv?: () => boolean;
  /** Protokoll. Mailtexte und Adressen werden nie protokolliert. */
  log?: (zeile: string) => void;
  /** Fuer Tests austauschbar. */
  speicher?: VerfolgungSpeicher;
  einstellungen?: VerfolgungEinstellungen;
  postfachStand?: () => PostfachStand;
  jetzt?: () => Date;
  /** Wartezeit bis zum ersten Lauf nach start() (Standard 90 Sekunden). */
  ersterTaktMs?: number;
}

/** Was das Chat-Werkzeug vom Dienst braucht. */
export interface MailVerfolgungSteuerung {
  stand(): VerfolgungStand;
  /** Wirft mit lesbarem Text, wenn die Verfolgung hier nicht verfuegbar ist. */
  einstellen(patch: { an?: boolean; linkedin?: boolean; taktMinuten?: number }): VerfolgungStand;
  /** Ein Durchgang sofort (auch vom Takt genutzt). */
  lauf(): Promise<VerfolgungLauf>;
}

const TAG_MS = 86_400_000;
const ERSTER_TAKT_MS = 90_000;
/** Erster Lauf (und nach Konto- oder Ordnerwechsel): hoechstens so weit zurueck. */
export const ERSTER_LAUF_TAGE = 14;
const KOPF_JE_ABRUF = 500;
const ABRUFE_JE_LAUF = 4;
/** Hoechstens so viele Mails je Lauf ganz lesen; der Rest folgt im naechsten Takt. */
const GEOEFFNET_JE_LAUF = 40;
/** Von einer ausgewaehlten Mail wird hoechstens so viel geladen (Text und Bericht stehen vorn). */
const INHALT_MAX_BYTES = 256 * 1024;
/** Laesst sich eine Mail so oft nicht laden, wird sie uebersprungen. */
const LADEVERSUCHE = 3;
/** So oft wird eine Antwort dem Modell vorgelegt (je Takt einmal), bevor sie ohne Einordnung gemeldet wird. */
const MODELLVERSUCHE = 2;

const HINWEIS_OHNE_GESENDET = "Im Postfach wurde kein Ordner für gesendete Mails gefunden. Ob ein Entwurf abgeschickt wurde, lässt sich deshalb nicht erkennen.";

class Abgebrochen extends Error {
  constructor() {
    super("abgebrochen");
  }
}

/** Das Modell hat gerade nicht geantwortet: hier aufhoeren, die Mail kommt beim naechsten Takt wieder. */
class SpaeterNochmal extends Error {}

export class MailVerfolgung implements MailVerfolgungSteuerung {
  private timer: NodeJS.Timeout | null = null;
  private gestartet = false;
  private laufend: Promise<VerfolgungLauf> | null = null;
  private abbruch: AbortController | null = null;
  private offen: VerfolgungPostfach | null = null;
  private hinweis: string | null = null;
  private ladefehler: { schluessel: string; anzahl: number } | null = null;
  private readonly modellfehler = new Map<string, number>();

  constructor(private readonly deps: VerfolgungDeps) {}

  private get speicher(): VerfolgungSpeicher {
    return this.deps.speicher ?? verfolgungSpeicher();
  }

  private get einstellungen(): VerfolgungEinstellungen {
    return this.deps.einstellungen ?? verfolgungEinstellungen();
  }

  private postfachStand(): PostfachStand {
    return (this.deps.postfachStand ?? postfachStand)();
  }

  private jetzt(): Date {
    return this.deps.jetzt?.() ?? new Date();
  }

  private log(zeile: string): void {
    this.deps.log?.(`[mail-verfolgung] ${zeile}`);
  }

  // ---- Start, Stopp, Takt ---------------------------------------------------------

  start(): void {
    if (this.gestartet) return;
    this.gestartet = true;
    this.planen(this.deps.ersterTaktMs ?? ERSTER_TAKT_MS);
  }

  /** Zeitgeber loeschen, laufenden Durchgang abbrechen, offene Verbindung schliessen. */
  async stop(): Promise<void> {
    this.gestartet = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.abbrechen();
  }

  private async abbrechen(): Promise<void> {
    this.abbruch?.abort();
    const p = this.offen;
    this.offen = null;
    if (p) await p.schliessen().catch(() => undefined);
  }

  private planen(ms: number): void {
    if (!this.gestartet) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.lauf()
        .catch(() => undefined)
        .finally(() => this.planen(this.taktMs()));
    }, ms);
    this.timer.unref?.();
  }

  private taktMs(): number {
    return taktBegrenzen(this.einstellungen.lesen().taktMinuten) * 60_000;
  }

  // ---- Stand und Einstellung ------------------------------------------------------

  stand(): VerfolgungStand {
    const p = this.postfachStand();
    const v = verfolgungVerfuegbar(p);
    const e = this.einstellungen.lesen();
    const an = v.ok && e.an && e.konto === v.konto;
    return {
      verfuegbar: v.ok,
      grund: v.ok ? null : v.grund,
      an,
      linkedin: an && e.linkedin,
      taktMinuten: e.taktMinuten,
      postfach: p.eingerichtet ? p.absender : null,
      eingeschaltetAm: an ? e.eingeschaltetAm : null,
      ...this.speicher.lauf(),
      hinweis: an ? this.hinweis : null,
      zahlen: this.speicher.zahlen(),
    };
  }

  einstellen(patch: { an?: boolean; linkedin?: boolean; taktMinuten?: number }): VerfolgungStand {
    const v = verfolgungVerfuegbar(this.postfachStand());
    const alt = this.einstellungen.lesen();
    const warAn = v.ok && alt.an && alt.konto === v.konto;
    const takt = patch.taktMinuten !== undefined ? taktBegrenzen(patch.taktMinuten) : alt.taktMinuten;
    if (patch.an === true) {
      if (!v.ok) throw new Error(v.grund);
      // Frisch eingeschaltet (auch nach entferntem und neu eingerichtetem Postfach): wie ein erster Lauf.
      if (!warAn) this.speicher.fortschrittVergessen();
      this.einstellungen.schreiben({
        an: true,
        konto: v.konto,
        eingeschaltetAm: warAn ? alt.eingeschaltetAm : this.jetzt().toISOString(),
        // Die LinkedIn-Auswertung gilt nie stillschweigend von einem frueheren Einschalten weiter.
        linkedin: patch.linkedin ?? (warAn ? alt.linkedin : false),
        taktMinuten: takt,
      });
      this.planen(warAn ? this.taktMs() : 5_000);
    } else if (patch.an === false) {
      this.einstellungen.schreiben({ an: false, linkedin: false, taktMinuten: takt });
      // Ein spaeteres Einschalten beginnt wieder wie ein erster Lauf (hoechstens 14 Tage zurueck).
      this.speicher.fortschrittVergessen();
      this.hinweis = null;
      void this.abbrechen();
    } else {
      if (patch.linkedin === true && !warAn) throw new Error(v.ok ? "Die Verfolgung ist ausgeschaltet. Schalte sie zuerst ein." : v.grund);
      this.einstellungen.schreiben({ ...(patch.linkedin !== undefined ? { linkedin: patch.linkedin } : {}), taktMinuten: takt });
      if (warAn) this.planen(this.taktMs());
    }
    return this.stand();
  }

  // ---- Ein Durchgang --------------------------------------------------------------

  lauf(): Promise<VerfolgungLauf> {
    if (this.laufend) return Promise.resolve({ status: "laeuft", gemeldet: 0, ausstehend: this.speicher.ausstehend().length });
    this.laufend = this.einLauf().finally(() => {
      this.laufend = null;
    });
    return this.laufend;
  }

  private async einLauf(): Promise<VerfolgungLauf> {
    const speicher = this.speicher;
    const ohne = (status: VerfolgungLauf["status"], fehler?: string): VerfolgungLauf => ({ status, gemeldet: 0, ausstehend: speicher.ausstehend().length, ...(fehler ? { fehler } : {}) });
    const stand = this.postfachStand();
    const v = verfolgungVerfuegbar(stand);
    if (!v.ok) return ohne("nicht_verfuegbar", v.grund);
    const e = this.einstellungen.lesen();
    if (!e.an || e.konto !== v.konto) return ohne("aus");
    if (this.deps.aktiv?.() === false) return ohne("pausiert");

    const abbruch = new AbortController();
    this.abbruch = abbruch;
    const signal = abbruch.signal;
    let gemeldet = 0;
    try {
      speicher.kontoSetzen(v.konto);
      speicher.aufraeumen(this.jetzt());
      gemeldet += await this.weitergeben(signal);
      // Ohne eigene Entwuerfe und ohne LinkedIn gibt es nichts zu suchen: dann wird das Postfach gar nicht geoeffnet.
      if (speicher.entwuerfe().length > 0 || e.linkedin) {
        const postfach = await (this.deps.postfach ?? imapVerfolgungPostfach)();
        this.offen = postfach;
        try {
          if (signal.aborted) throw new Abgebrochen();
          const ordner = await postfach.ordner();
          if (speicher.entwuerfe().length > 0) {
            this.hinweis = ordner.gesendet ? null : HINWEIS_OHNE_GESENDET;
            if (ordner.gesendet) await this.gesendetLesen(postfach, ordner.gesendet, signal);
          }
          const eigene = new Set([stand.eingerichtet ? adresseNormal(stand.absender) : "", stand.eingerichtet ? adresseNormal(stand.benutzer) : ""].filter((a) => a.includes("@")));
          await this.eingangLesen(postfach, ordner.eingang, { linkedin: e.linkedin, eigene }, signal);
        } finally {
          if (this.offen === postfach) this.offen = null;
          await postfach.schliessen().catch(() => undefined);
        }
        gemeldet += await this.weitergeben(signal);
      }
      if (signal.aborted) throw new Abgebrochen();
      speicher.laufMerken({}, this.jetzt());
      return { status: "ok", gemeldet, ausstehend: speicher.ausstehend().length };
    } catch (err) {
      if (signal.aborted || err instanceof Abgebrochen) return { status: "pausiert", gemeldet, ausstehend: speicher.ausstehend().length };
      const text = err instanceof Error ? err.message : String(err);
      speicher.laufMerken({ fehler: text }, this.jetzt());
      this.log(`Durchgang fehlgeschlagen: ${text}`);
      return { status: "fehler", gemeldet, ausstehend: speicher.ausstehend().length, fehler: text };
    } finally {
      if (this.abbruch === abbruch) this.abbruch = null;
    }
  }

  /** Vorgemerkte Ereignisse uebergeben; erst nach Erfolg gelten sie als gemeldet. */
  private async weitergeben(signal: AbortSignal): Promise<number> {
    const speicher = this.speicher;
    let n = 0;
    // Scheitert ein Ereignis, warten die spaeteren zum selben Kontakt (Reihenfolge gesendet → antwort bleibt).
    const wartet = new Set<string>();
    for (const e of [...speicher.ausstehend()]) {
      if (signal.aborted) break;
      const wer = e.leadId ?? e.email ?? e.person ?? e.belegHash;
      if (wartet.has(wer)) continue;
      try {
        await this.deps.onEreignis({ ...e });
        speicher.alsGemeldet(e, this.jetzt());
        n += 1;
      } catch (err) {
        wartet.add(wer);
        this.log(`Ereignis „${e.art}“ nicht übergeben, nächster Takt versucht es erneut: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return n;
  }

  private abruf(postfach: VerfolgungPostfach, rolle: OrdnerRolle, pfad: string): Promise<{ r: KopfAntwort; start: number }> {
    const f = this.speicher.fortschritt(rolle);
    const gilt = f && f.pfad === pfad ? f : null;
    return postfach
      .kopfzeilen(pfad, { uidValidity: gilt?.uidValidity ?? null, nachUid: gilt?.letzteUid ?? null, seit: new Date(this.jetzt().getTime() - ERSTER_LAUF_TAGE * TAG_MS), hoechstens: KOPF_JE_ABRUF })
      .then((r) => ({ r, start: gilt && gilt.uidValidity === r.uidValidity ? gilt.letzteUid : 0 }));
  }

  /** Gesendet-Ordner: nur Kopfzeilen. */
  private async gesendetLesen(postfach: VerfolgungPostfach, pfad: string, signal: AbortSignal): Promise<void> {
    const speicher = this.speicher;
    for (let runde = 0; runde < ABRUFE_JE_LAUF; runde++) {
      if (signal.aborted) throw new Abgebrochen();
      const { r, start } = await this.abruf(postfach, "gesendet", pfad);
      const koepfe: Array<{ m: KopfAbruf; k: Kopf }> = [];
      for (const m of r.mails) {
        try {
          koepfe.push({ m, k: await kopfLesen(m.kopf) });
        } catch {
          /* unlesbare Kopfzeilen: Mail auslassen */
        }
      }
      let letzte = start;
      for (const m of r.mails) letzte = Math.max(letzte, m.uid);
      speicher.stapel(() => {
        const index = new EntwurfIndex(speicher.entwuerfe());
        for (const { m, k } of koepfe) {
          const t = gesendetZuordnen(k, index, m.eingang);
          if (!t) continue;
          const hash = k.messageId ? idHash(k.messageId) : ersatzHash(pfad, r.uidValidity, m.uid);
          const zeitpunkt = (k.datum ?? m.eingang ?? this.jetzt()).toISOString();
          const neu = speicher.ereignisVormerken({ art: "gesendet", zeitpunkt, belegHash: hash, ...(t.email ? { email: t.email } : {}), ...bezugVon(t.entwurf) });
          speicher.entwurfAendern(t.entwurf.ref, { ...(t.entwurf.zustand === "abgelegt" ? { zustand: "gesendet" as const } : {}), ...(t.entwurf.gesendetAm ? {} : { gesendetAm: zeitpunkt }), gesendetHash: hash });
          index.hashMerken(hash, t.entwurf);
          if (neu) this.log(`Entwurf als gesendet erkannt (${t.ueber === "kennung" ? "Kennung" : "Empfänger und Betreff"})`);
        }
        speicher.fortschrittSetzen("gesendet", { pfad, uidValidity: r.uidValidity, letzteUid: r.mehr ? letzte : Math.max(letzte, r.uidNext - 1) });
      });
      if (!r.mehr) break;
    }
  }

  /** Posteingang: Kopfzeilen aller neuen Mails, Inhalt nur der ausgewaehlten. */
  private async eingangLesen(postfach: VerfolgungPostfach, pfad: string, opts: { linkedin: boolean; eigene: Set<string> }, signal: AbortSignal): Promise<void> {
    const speicher = this.speicher;
    let geoeffnet = 0;
    for (let runde = 0; runde < ABRUFE_JE_LAUF; runde++) {
      if (signal.aborted) throw new Abgebrochen();
      const { r, start } = await this.abruf(postfach, "eingang", pfad);
      const index = new EntwurfIndex(speicher.entwuerfe());
      let letzte = start;
      let voll = false;
      let fertig = false;
      try {
        for (const m of r.mails) {
          if (signal.aborted) throw new Abgebrochen();
          let k: Kopf | null = null;
          try {
            k = await kopfLesen(m.kopf);
          } catch {
            /* unlesbare Kopfzeilen: Mail auslassen */
          }
          const wahl = k ? eingangEinordnen(k, index, { ...opts, eingang: m.eingang }) : null;
          if (wahl && k && this.schonErfasst(wahl, k)) {
            // Nach einem neuen Abgleich des Ordners: bekannte Mails nicht noch einmal oeffnen.
            letzte = Math.max(letzte, m.uid);
          } else if (wahl) {
            if (geoeffnet >= GEOEFFNET_JE_LAUF) {
              voll = true;
              break;
            }
            geoeffnet += 1;
            const roh = await this.laden(postfach, pfad, r.uidValidity, m.uid);
            if (signal.aborted) throw new Abgebrochen();
            if (roh) {
              try {
                await this.auswerten(wahl, roh, m, pfad, r.uidValidity, index, opts.eigene, signal);
              } catch (err) {
                if (err instanceof Abgebrochen) throw err;
                if (err instanceof SpaeterNochmal) {
                  voll = true;
                  break;
                }
                this.log(`Eine Mail ließ sich nicht auswerten und wird übersprungen: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            letzte = Math.max(letzte, m.uid);
            speicher.fortschrittSetzen("eingang", { pfad, uidValidity: r.uidValidity, letzteUid: letzte });
          } else {
            letzte = Math.max(letzte, m.uid);
          }
        }
        fertig = true;
      } finally {
        // Auch bei Abbruch merken, was schon erledigt ist; die abgebrochene Mail kommt beim naechsten Takt wieder.
        const ende = fertig && !voll && !r.mehr ? Math.max(letzte, r.uidNext - 1) : letzte;
        if (fertig || letzte > start) speicher.fortschrittSetzen("eingang", { pfad, uidValidity: r.uidValidity, letzteUid: ende });
      }
      if (voll || !r.mehr) break;
    }
  }

  /** Ist zu dieser Mail schon ein Ereignis erfasst? (Zustellberichte lassen sich erst nach dem Oeffnen beurteilen.) */
  private schonErfasst(wahl: EingangWahl, k: Kopf): boolean {
    if (!k.messageId) return false;
    const belegHash = idHash(k.messageId);
    if (wahl.art === "antwort") {
      const email = k.von ?? wahl.entwurf.an[0];
      return this.speicher.bekannt({ art: "antwort", belegHash, ...(email ? { email } : {}) });
    }
    if (wahl.art === "linkedin") return this.speicher.bekannt({ art: "linkedin_angenommen", belegHash }) || this.speicher.bekannt({ art: "linkedin_kommentar", belegHash });
    return false;
  }

  /** Laedt eine ausgewaehlte Mail. Netzfehler brechen den Durchgang ab; scheitert dieselbe Mail wiederholt, wird sie uebersprungen. */
  private async laden(postfach: VerfolgungPostfach, pfad: string, uidValidity: string, uid: number): Promise<Buffer | null> {
    const schluessel = `${pfad}|${uidValidity}|${uid}`;
    try {
      const roh = await postfach.inhalt(pfad, uid, INHALT_MAX_BYTES);
      this.ladefehler = null;
      return roh;
    } catch (err) {
      const anzahl = this.ladefehler?.schluessel === schluessel ? this.ladefehler.anzahl + 1 : 1;
      this.ladefehler = { schluessel, anzahl };
      if (anzahl < LADEVERSUCHE) throw err;
      this.ladefehler = null;
      this.log(`Eine Mail ließ sich ${LADEVERSUCHE}-mal nicht laden und wird übersprungen.`);
      return null;
    }
  }

  private async auswerten(wahl: EingangWahl, roh: Buffer, m: KopfAbruf, pfad: string, uidValidity: string, index: EntwurfIndex, eigene: Set<string>, signal: AbortSignal): Promise<void> {
    const speicher = this.speicher;
    const mail = await mailLesen(roh);
    const k = mail.kopf;
    const hash = k.messageId ? idHash(k.messageId) : ersatzHash(pfad, uidValidity, m.uid);
    const datum = k.datum ?? m.eingang ?? this.jetzt();
    const zeitpunkt = datum.toISOString();

    if (wahl.art === "zustellbericht") {
      const bericht = zustellberichtLesen(mail, eigene);
      for (const u of bericht.unzustellbar) {
        // Erst ueber die Ursprungsmail, dann ueber die Adresse.
        let entwurf: VerfolgterEntwurf | undefined;
        for (const id of [...bericht.ursprungIds, ...k.bezuege]) entwurf ??= index.nachId(id);
        entwurf ??= index.nachRef(bericht.ursprungRef);
        if (entwurf && !entwurf.an.includes(u.email)) entwurf = undefined;
        entwurf ??= index.fuerAdresse(u.email, datum.getTime());
        if (!entwurf) continue;
        const ziel = entwurf;
        speicher.stapel(() => {
          const neu = speicher.ereignisVormerken({ art: "ruecklaeufer", zeitpunkt, belegHash: hash, email: u.email, ...bezugVon(ziel), grund: u.grund });
          if (!neu) return;
          speicher.entwurfAendern(ziel.ref, { ...(ziel.zustand === "beantwortet" ? {} : { zustand: "unzustellbar" as const }), unzustellbarAm: zeitpunkt });
          this.log("Rückläufer zu einem Entwurf erkannt");
        });
      }
      return;
    }

    if (wahl.art === "linkedin") {
      const l = linkedinLesen(mail);
      if (!l) return;
      if (speicher.ereignisVormerken({ art: l.art, zeitpunkt, belegHash: hash, person: l.person, ...(l.profilUrl ? { profilUrl: l.profilUrl } : {}), ...(l.beitragUrl ? { beitragUrl: l.beitragUrl } : {}), ...(l.auszug ? { auszug: l.auszug } : {}) })) {
        this.log(`LinkedIn-Benachrichtigung erkannt (${l.art === "linkedin_angenommen" ? "Kontaktanfrage angenommen" : "Kommentar oder Erwähnung"})`);
      }
      return;
    }

    const entwurf = wahl.entwurf;
    const email = k.von ?? entwurf.an[0];
    // Schon bekannt (z. B. nach einem neuen Abgleich des Ordners): nicht noch einmal einordnen.
    if (speicher.bekannt({ art: "antwort", belegHash: hash, ...(email ? { email } : {}) })) return;
    const ein = await antwortEinordnen({ kopf: k, text: mail.text }, this.deps.modell ?? null, { bezug: datum, signal, log: (z) => this.deps.log?.(z) });
    // Ein abgebrochener Modellaufruf ist keine Einordnung: Die Mail kommt beim naechsten Takt wieder.
    if (signal.aborted) throw new Abgebrochen();
    if (ein.modellFehlte) {
      const n = (this.modellfehler.get(hash) ?? 0) + 1;
      if (n < (this.deps.modellVersuche ?? MODELLVERSUCHE)) {
        this.modellfehler.set(hash, n);
        this.log("Antwort noch nicht eingeordnet (KI-Modell hat nicht geantwortet); neuer Versuch beim nächsten Takt");
        throw new SpaeterNochmal();
      }
    }
    this.modellfehler.delete(hash);
    speicher.stapel(() => {
      speicher.ereignisVormerken({
        art: "antwort",
        zeitpunkt,
        belegHash: hash,
        ...(email ? { email } : {}),
        ...bezugVon(entwurf),
        klasse: ein.klasse,
        begruendung: ein.begruendung,
        ...(ein.wiedervorlage ? { wiedervorlage: ein.wiedervorlage } : {}),
      });
      // Eine Abwesenheitsnotiz ist keine Antwort des Menschen: Der Zustand bleibt.
      if (ein.klasse !== "abwesenheit") speicher.entwurfAendern(entwurf.ref, { zustand: "beantwortet", beantwortetAm: zeitpunkt });
      this.log(`Antwort eingeordnet: ${ein.klasse} (${ein.quelle === "regel" ? "Regel" : ein.quelle === "modell" ? "Modell" : "ohne Modell"}, Zuordnung über ${wahl.ueber === "bezug" ? "Bezug" : "Absenderadresse"})`);
    });
  }
}

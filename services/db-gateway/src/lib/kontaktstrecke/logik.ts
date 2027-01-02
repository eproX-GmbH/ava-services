// Kontaktstrecke: reine Logik ohne Datenbank (docs/PLAN_KONTAKTSTRECKE.md KS1/KS2).
//
// Der Stand eines Leads ist ein Zustand je Stufe (faellig ab, vorbereitet, erledigt,
// uebersprungen). Jede gemeldete Aktivitaet schreibt ihn fort. Faelligkeit haengt am
// Zustand, nicht an einem Ausloeser: Ein verpasster Tag verliert nichts.

import { ERLEDIGT_SONST, ERLEDIGT_STANDARD, WIRKUNG_STANDARD, type AntwortKlasse, type LeadStatus, type Meldung, type Stand, type Strecke, type Stufe, type StufenStand, type Wirkung } from "./typen";

const TAG_MS = 86_400_000;

/** Heutiges Datum in Deutschland als JJJJ-MM-TT. */
export function heuteBerlin(jetzt: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(jetzt);
}

/** Datum (Berlin) eines Zeitpunkts. */
export function datumVon(zeitpunkt: string | undefined, heute: string): string {
  if (!zeitpunkt) return heute;
  const d = new Date(zeitpunkt);
  return Number.isNaN(d.getTime()) ? heute : heuteBerlin(d);
}

function alsUtc(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function plusTage(iso: string, n: number): string {
  return new Date(alsUtc(iso).getTime() + n * TAG_MS).toISOString().slice(0, 10);
}

/** 1 = Montag … 7 = Sonntag. */
export function wochentag(iso: string): number {
  const t = alsUtc(iso).getUTCDay();
  return t === 0 ? 7 : t;
}

export function istArbeitstag(iso: string, arbeitstage: number[]): boolean {
  return arbeitstage.includes(wochentag(iso));
}

/** Das Datum selbst, wenn es ein Arbeitstag ist, sonst der naechste. */
export function naechsterArbeitstag(iso: string, arbeitstage: number[]): string {
  if (arbeitstage.length === 0) return iso;
  let d = iso;
  for (let i = 0; i < 8 && !istArbeitstag(d, arbeitstage); i++) d = plusTage(d, 1);
  return d;
}

/** n Arbeitstage nach dem Datum; n = 0 ergibt den naechsten Arbeitstag (ggf. das Datum selbst). */
export function arbeitstagePlus(iso: string, n: number, arbeitstage: number[]): string {
  let d = naechsterArbeitstag(iso, arbeitstage);
  for (let i = 0; i < n; i++) d = naechsterArbeitstag(plusTage(d, 1), arbeitstage);
  return d;
}

/** Ab wann eine Stufe nach ihrem Ausgangspunkt dran ist. Gearbeitet wird nur an Arbeitstagen, auch wenn die Frist in Kalendertagen laeuft. */
export function faelligNach(datum: string, stufe: Pick<Stufe, "warteTage" | "warteArt">, arbeitstage: number[]): string {
  return stufe.warteArt === "kalendertage" ? naechsterArbeitstag(plusTage(datum, stufe.warteTage), arbeitstage) : arbeitstagePlus(datum, stufe.warteTage, arbeitstage);
}

export function erledigtDurch(stufe: Stufe): string[] {
  return stufe.erledigtDurch && stufe.erledigtDurch.length > 0 ? stufe.erledigtDurch : (ERLEDIGT_STANDARD[stufe.kanal] ?? ERLEDIGT_SONST);
}

export function istGeschlossen(st: StufenStand | undefined): boolean {
  return Boolean(st?.erledigtAm || st?.uebersprungenAm);
}

/** Pruefung einer Strecken-Definition: eindeutige Stufen, Vorgaenger vorhanden, kein Kreis. */
export function pruefeStufen(stufen: Stufe[]): string | null {
  const ids = new Set<string>();
  for (const s of stufen) {
    if (ids.has(s.id)) return `Stufe „${s.id}“ kommt doppelt vor.`;
    ids.add(s.id);
  }
  for (const s of stufen) {
    if (s.nach !== null && !ids.has(s.nach)) return `Stufe „${s.id}“ verweist auf die unbekannte Vorgängerstufe „${s.nach}“.`;
    if (s.nach === s.id) return `Stufe „${s.id}“ verweist auf sich selbst.`;
  }
  for (const s of stufen) {
    const gesehen = new Set<string>([s.id]);
    let v = s.nach;
    while (v !== null) {
      if (gesehen.has(v)) return `Die Stufen bilden einen Kreis (über „${v}“).`;
      gesehen.add(v);
      v = stufen.find((x) => x.id === v)?.nach ?? null;
    }
  }
  if (!stufen.some((s) => s.nach === null)) return "Mindestens eine Stufe muss ohne Vorgänger beginnen.";
  return null;
}

/** Lead geht in die Strecke: Stufen ohne Vorgaenger (und ohne Ausloeser) werden faellig. */
export function aktivieren(strecke: Pick<Strecke, "stufen" | "arbeitstage">, stand: Stand, heute: string): Stand {
  const neu: Stand = { ...stand };
  for (const s of strecke.stufen) {
    if (s.nach !== null || s.ausloeser) continue;
    if (neu[s.id]?.faelligAb || istGeschlossen(neu[s.id])) continue;
    neu[s.id] = { ...neu[s.id], faelligAb: faelligNach(heute, s, strecke.arbeitstage) };
  }
  return neu;
}

function nachfolgerFaellig(strecke: Pick<Strecke, "stufen" | "arbeitstage">, stand: Stand, stufeId: string, datum: string): void {
  for (const s of strecke.stufen) {
    if (s.nach !== stufeId || s.ausloeser) continue;
    if (stand[s.id]?.faelligAb || istGeschlossen(stand[s.id])) continue;
    stand[s.id] = { ...stand[s.id], faelligAb: faelligNach(datum, s, strecke.arbeitstage) };
  }
}

/** Nichts mehr zu tun: jede Stufe ohne Ausloeser ist geschlossen, und nichts Angefangenes ist offen. */
function durchlaufen(strecke: Pick<Strecke, "stufen">, stand: Stand): boolean {
  return strecke.stufen.length > 0 && strecke.stufen.every((s) => istGeschlossen(stand[s.id]) || (Boolean(s.ausloeser) && !stand[s.id]?.faelligAb));
}

/** Das Warten auf eine fehlende Angabe ist vorbei. */
function ohneWarten(st: StufenStand | undefined): StufenStand {
  if (!st?.wartetSeit) return { ...st };
  const { wartetSeit: _seit, geprueftAm: _am, grund: _grund, ...rest } = st;
  return rest;
}

/** Welche Stufe eine Meldung betrifft: die genannte, sonst die naechstliegende offene im Kanal. */
export function stufeFuer(strecke: Pick<Strecke, "stufen">, stand: Stand, m: Pick<Meldung, "kanal" | "stufe" | "ereignis">): Stufe | null {
  if (m.stufe) return strecke.stufen.find((s) => s.id === m.stufe) ?? null;
  const imKanal = strecke.stufen.filter((s) => s.kanal === m.kanal);
  if (imKanal.length === 0) return null;
  const offen = imKanal.filter((s) => !istGeschlossen(stand[s.id]));
  // Erst eine offene Stufe, die dieses Ereignis erledigt; dann vorbereitet, dann faellig, dann irgendeine offene.
  return (
    offen.find((s) => erledigtDurch(s).includes(m.ereignis) && (stand[s.id]?.vorbereitetAm || stand[s.id]?.faelligAb)) ??
    offen.find((s) => stand[s.id]?.vorbereitetAm) ??
    offen.find((s) => stand[s.id]?.faelligAb) ??
    offen[0] ??
    null
  );
}

export function wirkungFuer(strecke: Pick<Strecke, "wirkungen">, klasse: AntwortKlasse): Wirkung {
  if (klasse === "widerspruch") return "sperren";
  return strecke.wirkungen?.[klasse] ?? WIRKUNG_STANDARD[klasse];
}

export interface LeadZustand {
  status: LeadStatus;
  stand: Stand;
  pausiertBis: string | null;
  stoppGrund: string | null;
}

export interface Fortschritt extends LeadZustand {
  /** Stufe, die die Meldung betraf. */
  stufe: string | null;
  /** Was die Meldung ausgeloest hat, fuer die Rueckmeldung an den Aufrufer. */
  wirkung: Wirkung | "termin" | "durchlaufen" | "kanaele_angehalten" | null;
  /** Sperre, die anzulegen ist (Widerspruch). */
  sperre: { art: "widerspruch"; grund: string } | null;
  hinweis: string | null;
}

/** Anruf-Ergebnisse, die wie eine Antwortklasse wirken. */
const ERGEBNIS_ALS_KLASSE: Record<string, AntwortKlasse> = { spaeter: "spaeter", kein_interesse: "absage", widerspruch: "widerspruch" };

const WIEDERHOLUNGEN_STANDARD = 2;
const WIEDERHOLUNG_ABSTAND_STANDARD = 2;
const PAUSE_ARBEITSTAGE_STANDARD = 20;
const ABWESENHEIT_ARBEITSTAGE_STANDARD = 5;

/** Grund, aus dem ein Lead nach einer nicht eingeordneten Antwort steht. */
export const GRUND_UNKLAR = "Antwort: unklar";
export const GRUND_DURCHLAUFEN = "Alle Stufen durchlaufen";
export const GRUND_ANGENOMMEN = "Kontaktanfrage angenommen";

/** Schreibt den Zustand eines Leads nach einer gemeldeten Aktivitaet fort. */
export function fortschreiben(
  strecke: Pick<Strecke, "stufen" | "arbeitstage" | "wirkungen" | "abwesenheitTage"> & Partial<Pick<Strecke, "optionen">>,
  lead: LeadZustand,
  m: Meldung,
  heute: string,
): Fortschritt {
  const stand: Stand = Object.fromEntries(Object.entries(lead.stand ?? {}).map(([k, v]) => [k, { ...v }]));
  let status = lead.status;
  let pausiertBis = lead.pausiertBis;
  let stoppGrund = lead.stoppGrund;
  let wirkung: Fortschritt["wirkung"] = null;
  let sperre: Fortschritt["sperre"] = null;
  let hinweis: string | null = null;
  const datum = datumVon(m.zeitpunkt, heute);
  const stufe = stufeFuer(strecke, stand, m);
  // Die Kontaktanfrage war noch offen, als alles andere schon getan war: Auf die spaete Annahme wartet
  // noch eine Stufe („Nachricht nach Annahme“), also geht es weiter.
  if (status === "abgeschlossen" && stoppGrund === GRUND_DURCHLAUFEN && strecke.stufen.some((s) => s.ausloeser === m.ereignis && s.kanal === m.kanal && !stand[s.id]?.faelligAb && !istGeschlossen(stand[s.id]))) {
    status = "aktiv";
    stoppGrund = null;
  }
  // Beendete Leads behalten ihren Stand; festgehalten wird trotzdem, und ein Widerspruch sperrt immer.
  const beendet = status === "gestoppt" || status === "abgeschlossen" || status === "ausgeschieden";

  const erledige = (s: Stufe, grund?: string): void => {
    stand[s.id] = { ...ohneWarten(stand[s.id]), erledigtAm: datum, ...(grund ? { grund } : {}) };
    nachfolgerFaellig(strecke, stand, s.id, datum);
  };
  let angehalten = false;
  /** Die Person hat die Kontaktanfrage angenommen: offene Stufen der anderen Kanaele entfallen, der eigene Kanal laeuft weiter. */
  const halteAndereAn = (kanal: string): void => {
    const offen = strecke.stufen.filter((s) => s.kanal !== kanal && !istGeschlossen(stand[s.id]));
    if (offen.length === 0) return;
    angehalten = true;
    const vorbereitet = offen.filter((s) => stand[s.id]?.vorbereitetAm);
    for (const s of offen) stand[s.id] = { ...ohneWarten(stand[s.id]), uebersprungenAm: datum, grund: GRUND_ANGENOMMEN };
    // Was im selben Kanal auf eine davon gewartet hat, rueckt nach.
    for (const s of offen) nachfolgerFaellig(strecke, stand, s.id, datum);
    // Stand der Lead nur wegen einer dieser Stufen in der Pruefliste, ist die Frage erledigt.
    if (status === "pruefliste" && offen.some((s) => stoppGrund?.startsWith(`${s.name}: `))) {
      status = "aktiv";
      stoppGrund = null;
    }
    wirkung = "kanaele_angehalten";
    const namen = (l: Stufe[]): string => l.map((s) => `„${s.name}“`).join(", ");
    hinweis = `Angehalten: ${namen(offen)}.${vorbereitet.length > 0 ? ` Schon vorbereitet und nicht mehr auszuführen: ${namen(vorbereitet)}.` : ""}`;
  };
  const wende = (w: Wirkung, grund: string): void => {
    wirkung = w;
    if (w === "sperren") {
      sperre = { art: "widerspruch", grund };
      status = "gestoppt";
      stoppGrund = grund;
      pausiertBis = null;
      return;
    }
    if (beendet) return;
    if (w === "stoppen") {
      status = "gestoppt";
      stoppGrund = grund;
      pausiertBis = null;
    } else if (w === "pausieren") {
      status = "pausiert";
      pausiertBis = m.wiedervorlage ?? arbeitstagePlus(heute, PAUSE_ARBEITSTAGE_STANDARD, strecke.arbeitstage);
      stoppGrund = grund;
    } else if (w === "verschieben") {
      const bis = m.wiedervorlage ?? arbeitstagePlus(heute, strecke.abwesenheitTage ?? ABWESENHEIT_ARBEITSTAGE_STANDARD, strecke.arbeitstage);
      for (const s of strecke.stufen) {
        const st = stand[s.id];
        if (!st?.faelligAb || istGeschlossen(st)) continue;
        if (st.faelligAb < bis) stand[s.id] = { ...st, faelligAb: naechsterArbeitstag(bis, strecke.arbeitstage) };
      }
    } else if (w === "pruefliste") {
      status = "pruefliste";
      stoppGrund = grund;
    }
  };

  if (m.ereignis === "antwort") {
    const klasse = m.klasse ?? "unklar";
    wende(wirkungFuer(strecke, klasse), `Antwort: ${klasse}`);
  } else if (m.ereignis === "termin") {
    wirkung = "termin";
    if (!beendet || status === "gestoppt") {
      status = "abgeschlossen";
      stoppGrund = "Termin vereinbart";
      pausiertBis = null;
    }
  } else if (m.ereignis === "ergebnis") {
    const e = m.ergebnis ?? "";
    if (e === "termin") {
      if (stufe && !beendet) erledige(stufe);
      wirkung = "termin";
      if (!beendet || status === "gestoppt") {
        status = "abgeschlossen";
        stoppGrund = "Termin vereinbart";
        pausiertBis = null;
      }
    } else if (ERGEBNIS_ALS_KLASSE[e]) {
      if (stufe && !beendet) erledige(stufe);
      const klasse = ERGEBNIS_ALS_KLASSE[e]!;
      wende(wirkungFuer(strecke, klasse), `Anruf: ${e.replace("_", " ")}`);
    } else if (e === "nicht_erreicht") {
      if (stufe && !beendet) {
        const versuche = (stand[stufe.id]?.versuche ?? 0) + 1;
        const max = (stufe.wiederholungen ?? WIEDERHOLUNGEN_STANDARD) + 1;
        if (versuche >= max) {
          stand[stufe.id] = { ...stand[stufe.id], versuche };
          erledige(stufe, "nicht erreicht");
        } else {
          stand[stufe.id] = { ...stand[stufe.id], versuche, faelligAb: arbeitstagePlus(datum, stufe.wiederholungAbstand ?? WIEDERHOLUNG_ABSTAND_STANDARD, strecke.arbeitstage) };
          hinweis = `Versuch ${versuche} von ${max}, nächster Versuch ab ${stand[stufe.id]!.faelligAb}.`;
        }
      }
    } else if (stufe && !beendet) {
      erledige(stufe);
    }
  } else if (!beendet) {
    if (m.ereignis === "entwurf") {
      if (stufe && !stand[stufe.id]?.vorbereitetAm) stand[stufe.id] = { ...ohneWarten(stand[stufe.id]), vorbereitetAm: datum, ...(stand[stufe.id]?.faelligAb ? {} : { faelligAb: datum }) };
    } else if (m.ereignis === "uebersprungen") {
      if (stufe) {
        stand[stufe.id] = { ...ohneWarten(stand[stufe.id]), uebersprungenAm: datum, ...(m.notiz ? { grund: m.notiz.slice(0, 200) } : {}) };
        nachfolgerFaellig(strecke, stand, stufe.id, datum);
      }
    } else if (m.ereignis === "wartet") {
      // Eine Angabe fehlt: Der Lead bleibt in der Strecke, die Stufe ist weiter dran und wird taeglich neu geprueft.
      if (stufe && !istGeschlossen(stand[stufe.id]) && !stand[stufe.id]?.vorbereitetAm) {
        const st = stand[stufe.id];
        stand[stufe.id] = { ...st, faelligAb: st?.faelligAb ?? datum, wartetSeit: st?.wartetSeit ?? datum, geprueftAm: heute, ...(m.notiz ? { grund: m.notiz.slice(0, 200) } : {}) };
      }
    } else if (m.ereignis === "angenommen") {
      // Wer angenommen hat, wurde angefragt, auch wenn das Versenden nie gemeldet wurde.
      if (stufe && !stufe.ausloeser && !istGeschlossen(stand[stufe.id]) && erledigtDurch(stufe).some((e) => e === "angefragt" || e === "angenommen")) erledige(stufe);
      if (strecke.optionen?.annahmeHaeltAn) halteAndereAn(m.kanal);
    } else if (m.ereignis === "ruecklaeufer") {
      if (stufe) stand[stufe.id] = { ...stand[stufe.id], grund: "unzustellbar" };
      hinweis = "Unzustellbar: Adresse prüfen. Die übrigen Stufen laufen weiter.";
    } else if (stufe && erledigtDurch(stufe).includes(m.ereignis)) {
      erledige(stufe);
    }
  }

  // Stufen, die an einem Ereignis haengen (z. B. Nachricht nach angenommener Anfrage).
  if (!beendet) {
    for (const s of strecke.stufen) {
      if (s.ausloeser !== m.ereignis || s.kanal !== m.kanal) continue;
      if (stand[s.id]?.faelligAb || istGeschlossen(stand[s.id])) continue;
      stand[s.id] = { ...stand[s.id], faelligAb: faelligNach(datum, s, strecke.arbeitstage) };
    }
  }

  if (status === "aktiv" && durchlaufen(strecke, stand)) {
    status = "abgeschlossen";
    stoppGrund = (angehalten as boolean) ? GRUND_ANGENOMMEN : GRUND_DURCHLAUFEN;
    wirkung = wirkung ?? "durchlaufen";
  }

  return { status, stand, pausiertBis, stoppGrund, stufe: stufe?.id ?? null, wirkung, sperre, hinweis };
}

export interface Faellig {
  stufe: Stufe;
  /** vorbereiten = AVA ist dran; warten = vorbereitet, der Mensch ist dran. */
  zustand: "vorbereiten" | "warten";
  faelligAb: string;
}

/** Stufen eines aktiven Leads, die heute dran sind. */
export function faelligeStufen(strecke: Pick<Strecke, "stufen">, lead: Pick<LeadZustand, "status" | "stand">, heute: string): Faellig[] {
  if (lead.status !== "aktiv") return [];
  const out: Faellig[] = [];
  for (const s of strecke.stufen) {
    const st = lead.stand?.[s.id];
    if (!st?.faelligAb || istGeschlossen(st) || st.faelligAb > heute) continue;
    // Wartet auf eine Angabe und wurde heute schon angesehen.
    if (st.wartetSeit && st.geprueftAm === heute) continue;
    out.push({ stufe: s, zustand: st.vorbereitetAm ? "warten" : "vorbereiten", faelligAb: st.faelligAb });
  }
  return out;
}

/** Pausierter Lead, dessen Wiedervorlage erreicht ist: wieder aktiv, offene Stufen fruehestens heute. */
export function aufwecken(strecke: Pick<Strecke, "stufen" | "arbeitstage">, lead: LeadZustand, heute: string): LeadZustand | null {
  if (lead.status !== "pausiert" || !lead.pausiertBis || lead.pausiertBis > heute) return null;
  const stand: Stand = { ...lead.stand };
  const ab = naechsterArbeitstag(heute, strecke.arbeitstage);
  for (const s of strecke.stufen) {
    const st = stand[s.id];
    if (!st?.faelligAb || istGeschlossen(st)) continue;
    if (st.faelligAb < ab) stand[s.id] = { ...st, faelligAb: ab };
  }
  // Waehrend der Pause kann alles erledigt oder angehalten worden sein.
  if (durchlaufen(strecke, stand)) return { status: "abgeschlossen", stand, pausiertBis: null, stoppGrund: GRUND_DURCHLAUFEN };
  return { status: "aktiv", stand, pausiertBis: null, stoppGrund: null };
}

/** Interessen-Wert 0–100 aus dem Protokoll; getrennt vom Score der Kriterien. */
const INTERESSE_PUNKTE: Array<{ ereignis: string; klasse?: string; ergebnis?: string; punkte: number }> = [
  { ereignis: "antwort", klasse: "interesse", punkte: 50 },
  { ereignis: "antwort", klasse: "einwand", punkte: 20 },
  { ereignis: "antwort", klasse: "spaeter", punkte: 15 },
  { ereignis: "termin", punkte: 60 },
  { ereignis: "ergebnis", ergebnis: "termin", punkte: 60 },
  { ereignis: "ergebnis", ergebnis: "erreicht", punkte: 10 },
  { ereignis: "angenommen", punkte: 15 },
  { ereignis: "kommentar", punkte: 5 },
];

export function interesseAus(aktivitaeten: Array<{ ereignis: string; klasse?: string | null; ergebnis?: string | null }>): number {
  let summe = 0;
  for (const a of aktivitaeten) {
    const treffer = INTERESSE_PUNKTE.find((p) => p.ereignis === a.ereignis && (p.klasse === undefined || p.klasse === a.klasse) && (p.ergebnis === undefined || p.ergebnis === a.ergebnis));
    if (treffer) summe += treffer.punkte;
  }
  return Math.max(0, Math.min(100, summe));
}

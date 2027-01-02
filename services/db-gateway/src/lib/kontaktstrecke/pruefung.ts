// Kontaktstrecke KS3: einen Lead pruefen (docs/PLAN_KONTAKTSTRECKE.md). Verbindet den
// Feld-Lader, die Kriterien und den Abruf fehlender Datenquellen:
//
//   Felder laden (nur bis zur hoechsten Stufe, die die Strecke braucht)
//   → Kriterien bewerten (dreiwertig, mit Quelle)
//   → verfehlt: ausgeschieden · alles belegt: bereit · unbelegt trotz Quelle: Pruefliste
//   → Quelle fehlt: die guenstigste fehlende Stufe anstossen und beim naechsten Lauf weiter
//
// Der Abruf wird je Stufe hoechstens einmal am Tag angestossen und nach drei Versuchen
// aufgegeben (dann Pruefliste), damit kein Lead endlos Abfragen erzeugt.

import type pg from "pg";
import { felderIn } from "./ausdruck";
import { FELD_STUFEN, hoechsteStufe, type FeldStufe, type FirmenDaten, type PersonenQuelle } from "./felder";
import { istPersonenFeld, pruefe, type PruefErgebnis } from "./kriterien";
import { heuteBerlin } from "./logik";
import { speicherePruefung } from "./store";
import type { Lead, LeadStatus, Strecke } from "./typen";

/** Felder, die eine Strecke fuer Kriterien und Bewertung braucht. */
export function benoetigteFelder(strecke: Pick<Strecke, "kriterien" | "scoring">): string[] {
  const ids = new Set<string>(strecke.kriterien.map((k) => k.feld));
  for (const d of strecke.scoring?.dimensionen ?? []) for (const f of felderIn(d.formel)) ids.add(f);
  return [...ids];
}

export interface KurzabrufAuftrag {
  tenantId: string;
  actorId: string;
  companyIds: string[];
  mitGesellschafterliste: boolean;
  mitBestelldatum: boolean;
  /** Registerinhalt eigens neu holen, wenn die Rolle der Personen fehlt (nur mit Erlaubnis des Betreibers). */
  mitRolle?: boolean;
  /** Vorpruefung: zaehlt nicht als aktive Firma, kommt nicht in die Firmenliste. */
  vorpruefung?: boolean;
  /** Ein Vorgang je Strecke, Mitglied und Monat statt einem je Abruf. */
  transactionId?: string;
  vorgangName?: string;
}
export interface KurzabrufAntwort {
  angestossen: string[];
  geparkt: string[];
  unbekannt: string[];
  nichtUnterstuetzt: string[];
}

export interface PruefAbhaengigkeiten {
  ladeFelder: (companyIds: string[], opts: { bisStufe: FeldStufe; actorId: string; tenantId: string; heute?: string; personenAus?: PersonenQuelle; rolleNachholen?: boolean }) => Promise<Map<string, FirmenDaten>>;
  kurzabruf: (a: KurzabrufAuftrag) => Promise<KurzabrufAntwort>;
  speichere: typeof speicherePruefung;
  jetzt: () => Date;
  /** Weitere Leads derselben Firma (andere Personen); ohne Angabe wird keiner beruecksichtigt. */
  geschwister?: (tenantId: string, companyId: string, leadId: string) => Promise<Lead[]>;
  /** Portal-Abfragen, die die Pruefung dieses Mitglieds in der letzten Stunde ausgeloest hat (geschaetzt). */
  portalLast?: (tenantId: string, actorId: string, jetzt: Date) => Promise<number>;
  /** Davon noch unterwegs: angestossen, aber vom Rechner des Mitglieds noch nicht erledigt (geschaetzt). */
  portalOffen?: (tenantId: string, actorId: string, jetzt: Date) => Promise<number>;
}

/** Stand des Abfragebuchs auf dem Rechner des Mitglieds (Desktop ab 0.1.1040). */
export interface PortalMeldung {
  /** So viele Abfragen passen noch in die laufende Stunde. Gezaehlt sind nur beantwortete und laufende. */
  frei: number;
  /** Abfragen, die auf dem Rechner schon anstehen (Importe, Listen, Vorpruefungen). */
  offen: number;
}

export const MAX_VERSUCHE = 3;
/**
 * Nur noch fuer Clients ohne PortalMeldung (Desktop vor 0.1.1040, deren Rechner zum Teil noch 60 je
 * Stunde einhaelt): so viele Abfragen loest die Lead-Pruefung eines Mitglieds je Stunde aus, geschaetzt
 * und ohne Ruecksicht auf Fehlschlaege. Mit PortalMeldung darf sie alles nutzen, was im Abfragebuch
 * des Rechners frei ist (Joyce 2027-01-02). Umgebung KONTAKTSTRECKE_PORTAL_JE_STUNDE.
 */
export const PORTAL_BUDGET_JE_STUNDE = (() => {
  const n = Number(process.env.KONTAKTSTRECKE_PORTAL_JE_STUNDE);
  return Number.isInteger(n) && n >= 0 ? n : 40;
})();
/** Geschaetzte Portal-Abfragen je Abruf: Registerinhalt 2, Gesellschafterliste samt Abdruck 7. */
const PORTAL_KOSTEN: Record<1 | 2, number> = { 1: 2, 2: 7 };
/**
 * So viele Abfragen duerfen hoechstens gleichzeitig anstehen. Der Rechner arbeitet sie der Reihe nach
 * ab: Stuende die ganze Stunde schon in der Schlange, kaeme ein Import erst danach dran. Nachgelegt
 * wird alle paar Minuten, das reicht fuer die volle Stunde.
 */
export const PORTAL_OFFEN_HOECHSTENS = 30;
/** Felder, die die Rolle der Registerperson brauchen. */
const ROLLEN_FELDER = ["person.rolle", "person.istOrgan", "firma.geschaeftsfuehrer"];

/** Kennung des Vorgangs fuer die Vorpruefung: einer je Strecke, Mitglied und Monat. */
export function vorpruefungVorgang(streckeId: string, actorId: string, heute: string): string {
  return `vorpruefung:${streckeId}:${actorId}:${heute.slice(0, 7)}`.slice(0, 190);
}
const MIN_ABSTAND_MS = 20 * 3600_000;
/** Kommt aus dem chronologischen Abdruck, der eigens geladen wird. */
const DAUER_FELD = "person.rolleSeitJahre";

export interface PruefAntwort {
  urteil: PruefErgebnis["urteil"];
  begruendung: string;
  /** Datenquelle, die noch fehlt (Name fuer den Nutzer), nur bei „offen“. */
  fehlt: string | null;
  /** Was in diesem Aufruf angestossen wurde. */
  angestossen: "register" | "gesellschafter" | null;
  /**
   * „aufbereiten“: Die fehlende Quelle (Abschluss, Kontaktdaten) kommt nur mit der
   * vollstaendigen Aufbereitung der Firma; das stoesst die AVA des Nutzers an.
   */
  verlangt: "aufbereiten" | null;
  wartet: boolean;
  hinweis: string | null;
  score: number | null;
  scoreDetails: PruefErgebnis["scoreDetails"];
  person: { name: string; personId?: string } | null;
  lead: Lead;
}

const STUFEN_NAME = (s: FeldStufe): string => FELD_STUFEN.find((x) => x.stufe === s)?.name ?? `Stufe ${s}`;

/** Stand, den eine Pruefung am Lead setzen darf: nur vor dem Eintritt in die Strecke. */
function neuerStatus(alt: LeadStatus, urteil: PruefErgebnis["urteil"]): LeadStatus | undefined {
  const vorEintritt = alt === "pruefung" || alt === "pruefliste" || alt === "bereit";
  if (!vorEintritt) return undefined;
  if (urteil === "erfuellt") return alt === "bereit" ? undefined : "bereit";
  if (urteil === "ausgeschieden") return "ausgeschieden";
  if (urteil === "pruefliste") return alt === "pruefliste" ? undefined : "pruefliste";
  // offen: ein Lead, der schon im Vorrat war, bleibt dort; sonst weiter in Pruefung.
  return alt === "pruefliste" ? "pruefung" : undefined;
}

/**
 * Wann die Quelle einer Stufe fuer diese Firma zuletzt angestossen wurde. Registerblatt und
 * Gesellschafterliste gehoeren der Firma: Haben mehrere Personen einen eigenen Lead, holt der erste
 * sie fuer alle, statt je Person noch einmal abzufragen.
 */
function letzterAnstoss(leads: Lead[], stufe: FeldStufe): { am: string; versuche: number } | undefined {
  const alle = leads.flatMap((l) => l.pruefStand?.angestossen?.[String(stufe)] ?? []);
  if (alle.length === 0) return undefined;
  return { am: alle.map((x) => x.am).sort((a, b) => Date.parse(b) - Date.parse(a))[0]!, versuche: Math.max(...alle.map((x) => x.versuche)) };
}

/** Was eine Strecke zum Pruefen laden muss. */
function ladeplan(strecke: Strecke, rolleErlaubt: boolean): { felder: string[]; bisStufe: FeldStufe; ausKontakten: boolean; rolleNachholen: boolean } {
  const felder = benoetigteFelder(strecke);
  // Kommen die Ansprechpartner aus den Kontakten, braucht jedes Personen-Kriterium die Kontaktdaten.
  const ausKontakten = strecke.ansprechpartner === "kontakte" && felder.some(istPersonenFeld);
  // Die Rolle eigens nachholen nur, wenn die Strecke sie braucht und der Betreiber es erlaubt.
  const rolleNachholen = rolleErlaubt && felder.some((f) => ROLLEN_FELDER.includes(f));
  return { felder, bisStufe: ausKontakten ? 4 : hoechsteStufe(felder), ausKontakten, rolleNachholen };
}

function bewerte(strecke: Strecke, lead: Lead, geschwister: Lead[], daten: FirmenDaten | undefined, ausKontakten: boolean, heute: string): PruefErgebnis {
  const leer: FirmenDaten = { companyId: lead.companyId, name: lead.companyName, werte: {}, personen: [], stand: { 0: "fehlt", 1: "fehlt", 2: "fehlt", 3: "fehlt", 4: "fehlt" }, ...(ausKontakten ? { personenAus: "kontakte" as const } : {}) };
  const d = daten ?? leer;
  const r = pruefe(strecke, d, {
    personId: lead.personId,
    personName: lead.personName,
    nurDiesePerson: lead.personGebunden,
    ohnePersonen: geschwister.filter((g) => g.personGebunden),
    heute,
  });
  // Die Liste liegt vor, der Abdruck nicht (kein Platz in der Stunde, Portal ohne Antwort): Dann ist die
  // Dauer in der Rolle noch nicht abgerufen und nicht „unbelegt“. Nur sie darf noch fehlen.
  const offen = r.ergebnisse.filter((e) => e.muss && e.status === "unbekannt");
  if (r.urteil === "pruefliste" && d.stand[2] === "da" && r.person && r.person.werte[DAUER_FELD] === undefined && offen.length > 0 && offen.every((e) => e.feld === DAUER_FELD)) {
    return { ...r, urteil: "offen", naechsteStufe: 2, wartet: false, begruendung: "Der chronologische Abdruck fehlt noch." };
  }
  return r;
}

/** Was bei einem Lead als Naechstes geschieht; gilt fuer die Pruefung selbst und fuer die Auswahl, wer dran ist. */
type Schritt =
  | { art: "entschieden" }
  | { art: "wartet"; stufe: FeldStufe }
  | { art: "aufgegeben"; stufe: FeldStufe; versuche: number }
  | { art: "holen"; stufe: FeldStufe; versuche: number };

function naechsterSchritt(r: PruefErgebnis, leads: Lead[], jetzt: Date): Schritt {
  if (r.urteil !== "offen" || r.naechsteStufe === null) return { art: "entschieden" };
  const stufe = r.naechsteStufe;
  const frueher = letzterAnstoss(leads, stufe);
  const frisch = frueher ? jetzt.getTime() - Date.parse(frueher.am) < MIN_ABSTAND_MS : false;
  if (r.wartet || frisch) return { art: "wartet", stufe };
  if (frueher && frueher.versuche >= MAX_VERSUCHE) return { art: "aufgegeben", stufe, versuche: frueher.versuche };
  return { art: "holen", stufe, versuche: frueher?.versuche ?? 0 };
}

const istPortalStufe = (s: FeldStufe): s is 1 | 2 => s === 1 || s === 2;

/** So viele Portal-Abfragen darf die Lead-Pruefung dieses Mitglieds jetzt noch ausloesen. */
async function portalSpielraum(auth: { tenantId: string; actorId: string }, meldung: PortalMeldung | undefined, jetzt: Date, abh: Pick<PruefAbhaengigkeiten, "portalLast" | "portalOffen">): Promise<number> {
  if (!meldung) return abh.portalLast ? PORTAL_BUDGET_JE_STUNDE - (await abh.portalLast(auth.tenantId, auth.actorId, jetzt)) : Number.POSITIVE_INFINITY;
  // Angestossenes ist erst nach einem Moment auf dem Rechner; beide Zaehlungen sehen dasselbe, es gilt die hoehere.
  const offen = Math.max(meldung.offen, abh.portalOffen ? await abh.portalOffen(auth.tenantId, auth.actorId, jetzt) : 0);
  return Math.min(meldung.frei, PORTAL_OFFEN_HOECHSTENS) - offen;
}

/** Bei ausgeschoepftem Monatskontingent nicht in jeder Runde neu versuchen. */
const GEPARKT_PAUSE_MS = 6 * 3600_000;
/** So viele Leads laedt die Auswahl auf einmal. */
const AUSWAHL_BUENDEL = 50;

/**
 * Welche Leads in Pruefung jetzt weiterkommen: Daten eingetroffen, die naechste Quelle faellig oder
 * neu. Wer auf einen laufenden Abruf wartet, fehlt hier. Registerabrufe stehen nur so viele darin, wie
 * das Portal gerade hergibt; wer am weitesten ist, kommt zuerst.
 */
export async function pruefbareLeads(
  auth: { tenantId: string; actorId: string },
  strecke: Strecke,
  /** `pruefen`: Leads dieser Strecke in Pruefung; `alle`: saemtliche Leads derselben Firmen (weitere Personen). */
  leads: { pruefen: Lead[]; alle: Lead[] },
  opts: { limit: number; portal?: PortalMeldung; heute?: string; rolleNachholen?: boolean },
  abh: Pick<PruefAbhaengigkeiten, "ladeFelder" | "jetzt" | "portalLast" | "portalOffen">,
): Promise<Lead[]> {
  const jetzt = abh.jetzt();
  const geparkt = (l: Lead): boolean => !!l.pruefStand?.geparktAm && jetzt.getTime() - Date.parse(l.pruefStand.geparktAm) < GEPARKT_PAUSE_MS;
  const inPruefung = leads.pruefen.filter((l) => l.status === "pruefung" && !geparkt(l));
  if (inPruefung.length === 0) return [];
  const heute = opts.heute ?? heuteBerlin(jetzt);
  const plan = ladeplan(strecke, opts.rolleNachholen === true);
  const jeFirma = new Map<string, Lead[]>();
  for (const l of leads.alle) jeFirma.set(l.companyId, [...(jeFirma.get(l.companyId) ?? []), l]);
  const firmen = [...new Set(inPruefung.map((l) => l.companyId))];
  const schritte: Array<{ lead: Lead; schritt: Schritt }> = [];
  for (let i = 0; i < firmen.length; i += AUSWAHL_BUENDEL) {
    const ids = firmen.slice(i, i + AUSWAHL_BUENDEL);
    const daten = await abh.ladeFelder(ids, { bisStufe: plan.bisStufe, actorId: auth.actorId, tenantId: auth.tenantId, heute, ...(plan.ausKontakten ? { personenAus: "kontakte" as const } : {}), ...(plan.rolleNachholen ? { rolleNachholen: true } : {}) });
    for (const lead of inPruefung) {
      if (!ids.includes(lead.companyId)) continue;
      const geschwister = (jeFirma.get(lead.companyId) ?? []).filter((g) => g.id !== lead.id);
      const r = bewerte(strecke, lead, geschwister, daten.get(lead.companyId), plan.ausKontakten, heute);
      schritte.push({ lead, schritt: naechsterSchritt(r, [lead, ...geschwister], jetzt) });
    }
  }
  const holen = schritte.flatMap((x) => (x.schritt.art === "holen" && istPortalStufe(x.schritt.stufe) ? [{ lead: x.lead, stufe: x.schritt.stufe }] : []));
  const out = schritte.filter((x) => x.schritt.art !== "wartet" && !(x.schritt.art === "holen" && istPortalStufe(x.schritt.stufe))).map((x) => x.lead);
  if (holen.length > 0) {
    let frei = await portalSpielraum(auth, opts.portal, jetzt, abh);
    const seit = (l: Lead): string => l.pruefStand?.zuletzt ?? "";
    holen.sort((a, b) => b.stufe - a.stufe || seit(a.lead).localeCompare(seit(b.lead)));
    const gezaehlt = new Set<string>();
    for (const h of holen) {
      // Mehrere Personen einer Firma teilen sich den Abruf.
      if (gezaehlt.has(h.lead.companyId)) continue;
      if (PORTAL_KOSTEN[h.stufe] > frei) break;
      frei -= PORTAL_KOSTEN[h.stufe];
      gezaehlt.add(h.lead.companyId);
      out.push(h.lead);
    }
  }
  return out.slice(0, opts.limit);
}

export async function pruefeLead(
  pool: pg.Pool,
  auth: { tenantId: string; actorId: string },
  strecke: Strecke,
  lead: Lead,
  opts: { anstossen: boolean; heute?: string; rolleNachholen?: boolean; portal?: PortalMeldung },
  abh: PruefAbhaengigkeiten,
): Promise<PruefAntwort> {
  const heute = opts.heute ?? heuteBerlin(abh.jetzt());
  const { felder, bisStufe, ausKontakten, rolleNachholen } = ladeplan(strecke, opts.rolleNachholen === true);
  const daten = (await abh.ladeFelder([lead.companyId], { bisStufe, actorId: auth.actorId, tenantId: auth.tenantId, heute, ...(ausKontakten ? { personenAus: "kontakte" as const } : {}), ...(rolleNachholen ? { rolleNachholen: true } : {}) })).get(lead.companyId);
  const geschwister = abh.geschwister ? await abh.geschwister(auth.tenantId, lead.companyId, lead.id) : [];
  const r = bewerte(strecke, lead, geschwister, daten, ausKontakten, heute);

  let urteil = r.urteil;
  let begruendung = r.begruendung;
  let angestossen: PruefAntwort["angestossen"] = null;
  let verlangt: PruefAntwort["verlangt"] = null;
  let wartet = r.wartet;
  let hinweis: string | null = null;
  const stand = { ...(lead.pruefStand ?? {}), geparktAm: undefined as string | undefined, angestossen: { ...(lead.pruefStand?.angestossen ?? {}) } };
  const jetzt = abh.jetzt();

  const schritt = naechsterSchritt(r, [lead, ...geschwister], jetzt);
  if (schritt.art !== "entschieden") {
    const stufe = schritt.stufe;
    if (schritt.art === "wartet") {
      wartet = true;
      begruendung = `Warte auf: ${STUFEN_NAME(stufe)}.`;
    } else if (schritt.art === "aufgegeben") {
      urteil = "pruefliste";
      begruendung = `${STUFEN_NAME(stufe)} ließ sich nach ${schritt.versuche} Versuchen nicht abrufen.`;
    } else if (opts.anstossen) {
      const merke = (): void => {
        stand.angestossen[String(stufe)] = { am: jetzt.toISOString(), versuche: schritt.versuche + 1 };
      };
      if (istPortalStufe(stufe) && PORTAL_KOSTEN[stufe] > (await portalSpielraum(auth, opts.portal, jetzt, abh))) {
        // Nicht anstossen und keinen Versuch zaehlen: Die naechste Runde holt es nach.
        wartet = true;
        hinweis = "AVA fragt das Registerportal nur begrenzt oft je Stunde ab; der Abruf folgt von selbst, sobald wieder Platz ist.";
        begruendung = `Warte auf: ${STUFEN_NAME(stufe)}.`;
      } else if (istPortalStufe(stufe)) {
        const k = await abh.kurzabruf({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          companyIds: [lead.companyId],
          mitGesellschafterliste: stufe === 2,
          // Der Abdruck wird nur geladen, wenn die Strecke die Dauer in der Rolle wirklich braucht.
          mitBestelldatum: stufe === 2 && felder.includes(DAUER_FELD),
          ...(stufe === 1 && rolleNachholen ? { mitRolle: true } : {}),
          // Vor dem Eintritt in die Strecke ist der Abruf eine Vorpruefung.
          vorpruefung: true,
          transactionId: vorpruefungVorgang(strecke.id, auth.actorId, heute),
          vorgangName: `Vorprüfung: ${strecke.name}`,
        });
        if (k.angestossen.includes(lead.companyId)) {
          merke();
          angestossen = stufe === 1 ? "register" : "gesellschafter";
          wartet = true;
          begruendung = `${STUFEN_NAME(stufe)} wird abgerufen.`;
        } else if (k.geparkt.includes(lead.companyId)) {
          stand.geparktAm = jetzt.toISOString();
          hinweis = "Das Monatskontingent ist ausgeschöpft; der Abruf wartet.";
          wartet = true;
        } else if (k.nichtUnterstuetzt.includes(lead.companyId)) {
          // Kein Blatt im deutschen Registerportal: die Daten kommen nur mit der vollstaendigen Aufbereitung.
          merke();
          verlangt = "aufbereiten";
          wartet = true;
        } else {
          urteil = "pruefliste";
          begruendung = "Die Firma steht nicht in den Stammdaten; die Registerdaten lassen sich nicht abrufen.";
        }
      } else {
        // Abschluss und Kontaktdaten entstehen bei der vollstaendigen Aufbereitung der Firma.
        merke();
        verlangt = "aufbereiten";
        wartet = true;
        begruendung = `${STUFEN_NAME(stufe)} fehlt; die Firma wird vollständig aufbereitet.`;
      }
    }
  }

  const status = neuerStatus(lead.status, urteil);
  const gespeichert = await abh.speichere(pool, auth.tenantId, lead.id, {
    pruefung: r.ergebnisse,
    score: r.score,
    pruefStand: { ...stand, zuletzt: jetzt.toISOString(), urteil, begruendung },
    ...(status ? { status, stoppGrund: status === "ausgeschieden" || status === "pruefliste" ? begruendung : null } : {}),
    ...(r.person?.personId ? { personId: r.person.personId } : {}),
    ...(r.person?.name ? { personName: r.person.name } : {}),
  });

  return {
    urteil,
    begruendung,
    fehlt: r.urteil === "offen" && r.naechsteStufe !== null ? STUFEN_NAME(r.naechsteStufe) : null,
    angestossen,
    verlangt,
    wartet,
    hinweis,
    score: r.score,
    scoreDetails: r.scoreDetails,
    person: r.person ? { name: r.person.name, ...(r.person.personId ? { personId: r.person.personId } : {}) } : null,
    lead: gespeichert,
  };
}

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
  /** Portal-Abfragen, die die Pruefung dieses Mitglieds in der letzten Stunde ausgeloest hat. */
  portalLast?: (tenantId: string, actorId: string, jetzt: Date) => Promise<number>;
}

export const MAX_VERSUCHE = 3;
/**
 * So viele Portal-Abfragen darf die Lead-Pruefung eines Mitglieds je Stunde ausloesen. Ein
 * Rechner fragt das Registerportal hoechstens 120 Mal je Stunde (portal-buch.ts der Desktop-App);
 * der Rest bleibt fuer Importe und die Auffrischung auf demselben Rechner. Umgebung KONTAKTSTRECKE_PORTAL_JE_STUNDE.
 */
export const PORTAL_BUDGET_JE_STUNDE = (() => {
  const n = Number(process.env.KONTAKTSTRECKE_PORTAL_JE_STUNDE);
  return Number.isInteger(n) && n >= 0 ? n : 40;
})();
/** Geschaetzte Portal-Abfragen je Abruf: Registerinhalt 2, Gesellschafterliste samt Abdruck 7. */
const PORTAL_KOSTEN: Record<1 | 2, number> = { 1: 2, 2: 7 };
/** Felder, die die Rolle der Registerperson brauchen. */
const ROLLEN_FELDER = ["person.rolle", "person.istOrgan", "firma.geschaeftsfuehrer"];

/** Kennung des Vorgangs fuer die Vorpruefung: einer je Strecke, Mitglied und Monat. */
export function vorpruefungVorgang(streckeId: string, actorId: string, heute: string): string {
  return `vorpruefung:${streckeId}:${actorId}:${heute.slice(0, 7)}`.slice(0, 190);
}
const MIN_ABSTAND_MS = 20 * 3600_000;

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

export async function pruefeLead(
  pool: pg.Pool,
  auth: { tenantId: string; actorId: string },
  strecke: Strecke,
  lead: Lead,
  opts: { anstossen: boolean; heute?: string; rolleNachholen?: boolean },
  abh: PruefAbhaengigkeiten,
): Promise<PruefAntwort> {
  const heute = opts.heute ?? heuteBerlin(abh.jetzt());
  const felder = benoetigteFelder(strecke);
  // Kommen die Ansprechpartner aus den Kontakten, braucht jedes Personen-Kriterium die Kontaktdaten.
  const ausKontakten = strecke.ansprechpartner === "kontakte" && felder.some(istPersonenFeld);
  // Die Rolle eigens nachholen nur, wenn die Strecke sie braucht und der Betreiber es erlaubt.
  const rolleNachholen = opts.rolleNachholen === true && felder.some((f) => ROLLEN_FELDER.includes(f));
  const bisStufe: FeldStufe = ausKontakten ? 4 : hoechsteStufe(felder);
  const daten = (await abh.ladeFelder([lead.companyId], { bisStufe, actorId: auth.actorId, tenantId: auth.tenantId, heute, ...(ausKontakten ? { personenAus: "kontakte" as const } : {}), ...(rolleNachholen ? { rolleNachholen: true } : {}) })).get(lead.companyId);
  const leer: FirmenDaten = { companyId: lead.companyId, name: lead.companyName, werte: {}, personen: [], stand: { 0: "fehlt", 1: "fehlt", 2: "fehlt", 3: "fehlt", 4: "fehlt" }, ...(ausKontakten ? { personenAus: "kontakte" as const } : {}) };
  const geschwister = abh.geschwister ? await abh.geschwister(auth.tenantId, lead.companyId, lead.id) : [];
  const r = pruefe(strecke, daten ?? leer, {
    personId: lead.personId,
    personName: lead.personName,
    nurDiesePerson: lead.personGebunden,
    ohnePersonen: geschwister.filter((g) => g.personGebunden),
    heute,
  });

  let urteil = r.urteil;
  let begruendung = r.begruendung;
  let angestossen: PruefAntwort["angestossen"] = null;
  let verlangt: PruefAntwort["verlangt"] = null;
  let wartet = r.wartet;
  let hinweis: string | null = null;
  const stand = { ...(lead.pruefStand ?? {}), angestossen: { ...(lead.pruefStand?.angestossen ?? {}) } };
  const jetzt = abh.jetzt();

  if (r.urteil === "offen" && r.naechsteStufe !== null) {
    const stufe = r.naechsteStufe;
    const frueher = letzterAnstoss([lead, ...geschwister], stufe);
    const frisch = frueher ? jetzt.getTime() - Date.parse(frueher.am) < MIN_ABSTAND_MS : false;
    if (r.wartet || frisch) {
      wartet = true;
      begruendung = `Warte auf: ${STUFEN_NAME(stufe)}.`;
    } else if (frueher && frueher.versuche >= MAX_VERSUCHE) {
      urteil = "pruefliste";
      begruendung = `${STUFEN_NAME(stufe)} ließ sich nach ${frueher.versuche} Versuchen nicht abrufen.`;
    } else if (opts.anstossen) {
      const merke = (): void => {
        stand.angestossen[String(stufe)] = { am: jetzt.toISOString(), versuche: (frueher?.versuche ?? 0) + 1 };
      };
      const last = (stufe === 1 || stufe === 2) && abh.portalLast ? await abh.portalLast(auth.tenantId, auth.actorId, jetzt) : 0;
      if ((stufe === 1 || stufe === 2) && last + PORTAL_KOSTEN[stufe] > PORTAL_BUDGET_JE_STUNDE) {
        // Nicht anstossen und keinen Versuch zaehlen: Der naechste Lauf holt es nach.
        wartet = true;
        hinweis = "Das Registerportal erlaubt nur eine begrenzte Zahl von Abfragen je Stunde; der Abruf folgt im nächsten Lauf.";
        begruendung = `Warte auf: ${STUFEN_NAME(stufe)}.`;
      } else if (stufe === 1 || stufe === 2) {
        const k = await abh.kurzabruf({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          companyIds: [lead.companyId],
          mitGesellschafterliste: stufe === 2,
          // Der Abdruck wird nur geladen, wenn die Strecke die Dauer in der Rolle wirklich braucht.
          mitBestelldatum: stufe === 2 && felder.includes("person.rolleSeitJahre"),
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

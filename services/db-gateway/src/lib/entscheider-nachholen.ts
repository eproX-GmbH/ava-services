// Entscheider: fehlende Registerdaten nachholen (Umsetzungskatalog 2026-12-13, B16).
//
// Befund Patrick 2026-12-15: Der Datenpunkt "geschaeftsfuehrender Gesellschafter" war da, kam
// aber an sechs von sieben geprueften Firmen als "nicht entscheidbar" heraus. Es fehlten die
// Eingaben: die Gesellschafterliste (Firmen, deren Registerstufe vor v0.1.1008 lief), die Rolle
// der Personen (Registerabrufe von vor dem 12.12.) oder die Liste der Holding. Die Leseroute las
// nur; nachholen konnte allein die Lead-Pruefung der Kontaktstrecke, und die stuendliche
// Nachholung schafft zwei Firmen je Nutzer und Takt.
//
// Hier wird gezielt angestossen, was fuer das Urteil zu EINER Firma fehlt, mit dem Kurzweg der
// Verflechtungen (nur Register und Liste beim Nutzer, keine Folge-Producer, kein LLM im Gateway):
//
//   * die Firma selbst, wenn Registerblatt oder Rollen oder ihre Liste fehlen, aber nur, wenn sie
//     im Bestand des Nutzers steht: Zweck "nachholung", ohne Kontingent, im Monats-Vorgang der
//     Nachholung. Eine Firma ausserhalb des Bestands wird nicht angefasst (erst aufnehmen).
//   * die Firmen der Beteiligungskette (Holdings) ohne gelesene Liste, hoechstens
//     KETTE_JE_AUFRUF: im Bestand als "nachholung", sonst als "vorpruefung" (eigener Zaehler der
//     Organisation, kein Eintrag in der Firmenliste).
//
// Bremsen: dieselbe Firma fruehestens nach 6 Stunden erneut, nach drei Anstoessen einmal am Tag
// (Gedaechtnis im Prozess, wie die Nachholung); eine Liste, deren Lesung eben erst gescheitert ist
// oder dauerhaft scheitert, wird nicht erneut verlangt. Das Stundenfenster des Registerportals
// verwaltet der Producer selbst (Warteschlange, Umsetzungskatalog B12).
//
// Eine Liste, die der alte Leser verworfen hat, gilt hier als lesbar (G6, LESER_STAND in
// gesellschafterliste-nachholung.ts): Diese Route ruft nur das Werkzeug company_entscheider, und
// das gibt es erst in Apps mit dem neuen Leser. Befund Horstmann 2026-12-15: am 13.12. verworfen
// ("weder Stammkapital noch vollstaendige Prozentangaben"), danach von niemandem neu gelesen.

import type { EntscheiderLuecken } from "./entscheider";
import { istDauerhafterFehler, istGesperrt, nachholVorgang, NACHHOL_VORGANG_NAME, type Gedaechtnis, type ListenStand } from "./gesellschafterliste-nachholung";
import type { RegisterKurzabrufEingabe, RegisterKurzabrufErgebnis } from "./kontaktstrecke/register-kurzabruf";

/** So viele Firmen der Kette werden je Aufruf hoechstens angestossen (je Liste rund 7 Portal-Abfragen). */
export const KETTE_JE_AUFRUF = 3;
/** So viele Firmen der Kette werden je Aufruf hoechstens geprueft (Stand der Listen bei master-data). */
export const KETTE_HOECHSTENS_GEPRUEFT = 20;
export const KETTE_VORGANG_NAME = "Entscheider: Listen beteiligter Firmen";

export type AusgelassenGrund =
  /** Die Firma steht nicht im Bestand des Nutzers. */
  | "nicht_im_bestand"
  /** In den letzten Stunden schon angestossen. */
  | "kuerzlich_angestossen"
  /** Die letzte Lesung der Liste ist eben erst gescheitert oder scheitert dauerhaft. */
  | "liste_nicht_lesbar"
  /** Kontingent der Organisation erschoepft (master-data hat die Firma geparkt). */
  | "kontingent"
  | "unbekannt"
  | "kein_deutsches_register";

export interface NachholErgebnis {
  /** Firmen, fuer die ein Registerlauf veroeffentlicht wurde. */
  angestossen: string[];
  ausgelassen: Array<{ companyId: string; grund: AusgelassenGrund }>;
}

export interface NachholAbhaengigkeiten {
  /** Bestand des Nutzers (Firmen seiner Vorgaenge ohne geloeschte und ruhende). */
  bestand: () => Promise<Set<string>>;
  /**
   * Stand der Listen dieser Firmen, nur die offenen (ohne Stand oder mit aelterem Fehler);
   * null = master-data kennt den Endpunkt nicht, dann gilt jede Liste als offen.
   */
  offeneListen: (companyIds: string[]) => Promise<Array<{ companyId: string; stand: ListenStand }> | null>;
  anstossen: (e: RegisterKurzabrufEingabe) => Promise<RegisterKurzabrufErgebnis>;
  gedaechtnis: Gedaechtnis;
  jetzt?: () => Date;
}

/** Ein Vorgang je Nutzer und Monat fuer Holdings ausserhalb des Bestands (Vorpruefung). */
export function ketteVorgang(actorId: string, jetzt: Date): string {
  const monat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit" }).format(jetzt);
  return `entscheider-kette:${actorId}:${monat}`.slice(0, 190);
}

/**
 * Was laut Luecken zu holen waere: die Firma selbst und die Firmen der Kette, ohne die, deren
 * Abruf schon laeuft (sonst liest der Producer dieselbe Liste zweimal). Begrenzt wird erst beim
 * Anstossen: Sind die ersten Firmen nicht nachholbar, kommen die naechsten zum Zug.
 */
export function nachholWunsch(luecken: EntscheiderLuecken): { ziel: boolean; zielNurListe: boolean; kette: string[] } {
  const laeuft = new Set(luecken.ketteLaeuft ?? []);
  const kette = [...new Set(luecken.kette.map((k) => k.companyId))].filter((id) => !laeuft.has(id)).slice(0, KETTE_HOECHSTENS_GEPRUEFT);
  return { ziel: luecken.register || luecken.gesellschafterliste, zielNurListe: !luecken.register && luecken.gesellschafterliste, kette };
}

export async function entscheiderNachholen(
  auth: { tenantId: string; actorId: string },
  companyId: string,
  luecken: EntscheiderLuecken,
  abh: NachholAbhaengigkeiten,
): Promise<NachholErgebnis> {
  const ergebnis: NachholErgebnis = { angestossen: [], ausgelassen: [] };
  const wunsch = nachholWunsch(luecken);
  if (!wunsch.ziel && wunsch.kette.length === 0) return ergebnis;

  const jetzt = (abh.jetzt ?? (() => new Date()))();
  const t = jetzt.getTime();
  const schluessel = (id: string): string => `${auth.actorId}|${id}`;
  const lasse = (id: string, grund: AusgelassenGrund): void => {
    ergebnis.ausgelassen.push({ companyId: id, grund });
  };
  const bestand = await abh.bestand();

  // Wessen Liste verlangt wird: die Kette immer, die Firma selbst nur, wenn ihr allein die Liste
  // fehlt. Fehlt ihr das Registerblatt oder die Rolle, laeuft der Abruf unabhaengig vom Listenstand.
  const listeGefragt = [...(wunsch.ziel && wunsch.zielNurListe ? [companyId] : []), ...wunsch.kette];
  const offen = listeGefragt.length > 0 ? await abh.offeneListen(listeGefragt) : [];
  const listeLesbar = (id: string): boolean => offen === null || offen.some((o) => o.companyId === id && !istDauerhafterFehler(o.stand, true));

  const nachholung: string[] = [];
  const vorpruefung: string[] = [];
  const pruefe = (id: string, istZiel: boolean): void => {
    if (istZiel && !bestand.has(id)) return lasse(id, "nicht_im_bestand");
    if (istGesperrt(abh.gedaechtnis.get(schluessel(id)), t)) return lasse(id, "kuerzlich_angestossen");
    if ((!istZiel || wunsch.zielNurListe) && !listeLesbar(id)) return lasse(id, "liste_nicht_lesbar");
    (bestand.has(id) ? nachholung : vorpruefung).push(id);
  };
  if (wunsch.ziel) pruefe(companyId, true);
  const vorKette = nachholung.length + vorpruefung.length;
  for (const id of wunsch.kette) {
    if (nachholung.length + vorpruefung.length - vorKette >= KETTE_JE_AUFRUF) break;
    if (id !== companyId) pruefe(id, false);
  }

  const starte = async (ids: string[], zweck: "nachholung" | "vorpruefung"): Promise<void> => {
    if (ids.length === 0) return;
    const r = await abh.anstossen({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      companyIds: ids,
      mitGesellschafterliste: true,
      mitBestelldatum: false,
      // Gibt den Stand nur frei, wenn ALLEN Personen der Firma die Rolle fehlt, hoechstens
      // einmal in 30 Tagen (register-kurzabruf.ts).
      mitRolle: true,
      zweck,
      transactionId: zweck === "nachholung" ? nachholVorgang(auth.actorId, jetzt) : ketteVorgang(auth.actorId, jetzt),
      vorgangName: zweck === "nachholung" ? NACHHOL_VORGANG_NAME : KETTE_VORGANG_NAME,
    });
    for (const id of r.angestossen) {
      ergebnis.angestossen.push(id);
      abh.gedaechtnis.set(schluessel(id), { am: t, mal: (abh.gedaechtnis.get(schluessel(id))?.mal ?? 0) + 1 });
    }
    for (const id of r.geparkt) lasse(id, "kontingent");
    for (const id of r.unbekannt) lasse(id, "unbekannt");
    for (const id of r.nichtUnterstuetzt) lasse(id, "kein_deutsches_register");
  };
  await starte(nachholung, "nachholung");
  await starte(vorpruefung, "vorpruefung");
  return ergebnis;
}

/** Satz fuer den Nutzer je ausgelassener Firma (Werkzeug und Chat geben ihn weiter). */
export function ausgelassenText(grund: AusgelassenGrund): string {
  switch (grund) {
    case "nicht_im_bestand":
      return "Die Firma steht nicht in deinem Bestand; nimm sie zuerst auf.";
    case "kuerzlich_angestossen":
      return "Der Abruf wurde in den letzten Stunden schon angestoßen; das Ergebnis steht noch aus oder der Versuch ist gescheitert.";
    case "liste_nicht_lesbar":
      return "Die Gesellschafterliste ließ sich zuletzt nicht lesen; AVA versucht es später von selbst erneut.";
    case "kontingent":
      return "Das Kontingent deiner Organisation ist ausgeschöpft; der Abruf wartet.";
    case "unbekannt":
      return "Die Firma steht nicht in den Stammdaten.";
    case "kein_deutsches_register":
      return "Für diese Firma gibt es kein Blatt im deutschen Registerportal.";
  }
}

// Kontaktstrecke KS3 Nr. 2 und 3 (docs/PLAN_KONTAKTSTRECKE.md): Register-Kurzabruf.
//
// Stoesst fuer Firmen nur den Registerlauf an (Weg der Verflechtungen: structured-content
// beim Nutzer, keine Folge-Producer, kein LLM fuer Website, Profil und Kontakte). Schalter:
//
//   mitGesellschafterliste  false = die Gesellschafterliste wird in diesem Lauf nicht geladen
//                           (Marker "ohne-gesellschafterliste"). true = wie im Kurzweg ueblich:
//                           der Producer laedt sie, wenn die Organisation Verflechtungen
//                           erlaubt und die letzte Pruefung aelter als 30 Tage ist. Eine
//                           gelesene Liste stoesst wie immer die Firmen-Gesellschafter an
//                           (eine Ebene), das kostet weitere Portal-Abfragen.
//   mitBestelldatum         true = zusaetzlich den chronologischen Abdruck laden und daraus
//                           nur das Bestelldatum der Personen ergaenzen, ersatzweise die
//                           Untergrenze "spaetestens seit" (Marker "bestelldatum").
//                           Der Marker geht nur an Firmen, bei denen einer Person beides fehlt
//                           (bestelltAm und die Untergrenze bestelltSpaetestens) und deren
//                           Abdruck nicht schon in den letzten 30 Tagen gelesen wurde.
//   mitRolle                true = fehlt bei einer Firma ALLEN gespeicherten Personen die Rolle
//                           (Stand eines aelteren Producers oder aus dem Abdruck), wird der
//                           Stand freigegeben, damit der strukturierte Inhalt neu geholt wird,
//                           obwohl er noch frisch ist; hoechstens einmal in 30 Tagen je Firma.
//
// Je Person (ManagingDirector in der structured-content-Datenbank), nie vermischt:
//   rolle, rollenCode   Rolle laut strukturiertem Registerinhalt (Klartext und Code); die grobe
//                       Klasse rollenArt (organ, prokura, sonstige) leitet lib/register-rolle.ts ab
//   bestelltAm          belegter Tag der Eintragung der Bestellung
//   bestelltSpaetestens Untergrenze: fruehester Registerbeleg, an dem die Person in diesem Amt
//                       genannt ist; die Bestellung kann frueher liegen. Der Producer setzt sie
//                       nur, wenn bestelltAm nicht belegt ist.
//   bestelltAmt         Amt laut chronologischem Abdruck, zu dem die beiden Daten gehoeren
// Leseregel fuer "seit mindestens N Jahren im Organ": nur wenn bestelltAmt "organ" ist,
// dann bestelltAm, sonst bestelltSpaetestens.
//
// Portal-Abfragen je Firma beim Nutzer (Nutzungsordnung: 60 je Stunde), Zaehlung wie im
// Producer (Suche und jedes Dokument je eine):
//   Registerinhalt  2 (Suche, SI); 0, wenn der Stand juenger als 30 Tage ist
//   Bestelldatum    +1 in derselben Sitzung; +2 (eigene Suche), wenn der Stand frisch ist
//   Gesellschafterliste  5 bis 6 (eigene Sitzung: Suche, DK, Baum, Download)
//
// Kein LLM und kein Dokument im Gateway: hier laufen nur Auswahl und Anstoss.

import { randomUUID } from "node:crypto";
import { logger } from "../logger";
import { ensureMerkhilfeSchema } from "../persist-bus";
import { getGatewayPool, getProducerPool } from "../producer-pools";
import { istRollenArt, rollenArtAus, type RollenArt } from "../register-rolle";
import { frischeLoeschen } from "../rollen";
import { kurzwegAnstossen, type Anstoss, type KurzwegMarker } from "../verflechtungen";

/** master-data nimmt hoechstens so viele Firmen je Aufruf. */
const BUENDEL = 200;
/** Obergrenze je Aufruf dieser Funktion; mehr gehoert in mehrere Vorgaenge. */
export const KURZABRUF_MAX_FIRMEN = 2000;
/** So lange wird derselbe Abdruck nicht erneut verlangt, auch wenn er nichts ergab. */
export const ABDRUCK_SPERRE_TAGE = 30;
/** So lange wird ein Stand nicht erneut wegen fehlender Rollen freigegeben. */
export const ROLLE_SPERRE_TAGE = 30;

type Abfrage = { query: (q: string, p?: unknown[]) => Promise<unknown> };

export type RegisterKurzabrufEingabe = {
  tenantId: string;
  /** Nutzer, bei dem der Producer laeuft (Keycloak-Subject); an ihn geht der Ausloeser. */
  actorId: string;
  companyIds: string[];
  mitGesellschafterliste: boolean;
  mitBestelldatum: boolean;
  /**
   * Rolle der Personen sicherstellen: Fehlt sie bei einer Firma allen gespeicherten Personen,
   * wird der strukturierte Inhalt neu geholt, auch wenn der Stand noch frisch ist (2
   * Portal-Abfragen). Hoechstens einmal in ROLLE_SPERRE_TAGE je Firma.
   */
  mitRolle?: boolean;
  /** Name des Vorgangs in der App. */
  vorgangName?: string;
  /** Bestehenden Vorgang erweitern statt einen neuen anzulegen. */
  transactionId?: string;
  /**
   * Vorpruefung eines Kandidaten: zaehlt nicht als aktive Firma und nimmt die Firma nicht in
   * die Firmenliste des Nutzers (siehe kurzwegAnstossen, zweck).
   */
  vorpruefung?: boolean;
  /**
   * Zweck des Laufs, hat Vorrang vor `vorpruefung`. "nachholung" (B16, wie die Nachholung der
   * Gesellschafterlisten): Die Firma steht schon im Bestand des Nutzers; gelesen werden nur
   * Register und Liste, ohne Kontingent und ohne zweiten Eintrag in der Firmenliste.
   */
  zweck?: "vorpruefung" | "nachholung";
  /**
   * Abdruck auch laden, wenn alle bekannten Personen der Firma schon ein Bestelldatum oder
   * eine Untergrenze haben oder der Abdruck kuerzlich gelesen wurde.
   */
  bestelldatumErneut?: boolean;
};

export type RegisterKurzabrufErgebnis = {
  transactionId: string;
  /** Ausloeser veroeffentlicht. */
  angestossen: string[];
  /** Kontingent erschoepft: master-data hat die Firma geparkt. */
  geparkt: string[];
  /** Firma steht nicht in den Stammdaten. */
  unbekannt: string[];
  /** Kein Blatt im deutschen Registerportal (AT, CH, UK, Firmen ohne Register …). */
  nichtUnterstuetzt: string[];
  /** Firmen, deren Lauf den Marker "bestelldatum" traegt. */
  mitBestelldatum: string[];
  /** Jede bekannte Person hat schon ein Bestelldatum oder eine Untergrenze: Lauf ohne Abdruck. */
  bestelldatumVorhanden: string[];
  /**
   * Der Abdruck wurde in den letzten 30 Tagen gelesen und ergab fuer die offenen Personen
   * nichts: Lauf ohne Abdruck (Merkhilfe gegen wiederholte Abrufe).
   */
  abdruckKuerzlichGelesen: string[];
  /**
   * mitRolle: Firmen, deren Stand freigegeben wurde, damit der strukturierte Inhalt wegen
   * fehlender Rollen neu geholt wird (auch wenn die Firma geparkt wurde: der naechste Lauf
   * holt ihn dann).
   */
  rolleNeuGeholt: string[];
  /**
   * false: master-data hat die Zusatz-Marker nicht bestaetigt (aelterer Stand). Die Laeufe
   * sind dann gewoehnliche Kurzwege: ohne Bestelldatum, mit Gesellschafterliste.
   */
  markerUebernommen: boolean;
};

export type BestelldatumStand = {
  /** Jede gespeicherte Person hat bestelltAm oder bestelltSpaetestens (mindestens eine Person). */
  vorhanden: Set<string>;
  /** Nicht vollstaendig, aber der Abdruck wurde kuerzlich gelesen und seither kam niemand hinzu. */
  kuerzlichGelesen: Set<string>;
};

export type RegisterKurzabrufAbhaengigkeiten = {
  anstossen: typeof kurzwegAnstossen;
  /** Welche Firmen den Abdruck nicht brauchen (siehe bestelldatumStandAusBestand). */
  bestelldatumStand: (companyIds: string[]) => Promise<BestelldatumStand>;
  /** Firmen, deren Stand wegen fehlender Rollen neu geholt werden soll (siehe rolleFehltImBestand). */
  rolleFehlt: (companyIds: string[]) => Promise<Set<string>>;
  /** Stand dieser Firmen freigeben und den Zeitpunkt merken (siehe standFuerRolleFreigeben). */
  standFreigeben: (companyIds: string[]) => Promise<void>;
  /** Merker „Rolle angefordert“ loeschen, wenn fuer die Firma kein Lauf zustande kam (siehe rolleMerkerLoeschen). */
  rolleMerkerZuruecknehmen: (companyIds: string[]) => Promise<void>;
  neueId: () => string;
};

/** Deutsche Registerfirma: "<GERICHT>_<HRA|HRB|GnR|PR|VR>_<Nummer>" (wie companyIdAus). */
export function istDeutscheRegisterfirma(companyId: string): boolean {
  return /^[A-Z0-9]+_(HRA|HRB|GNR|PR|VR)_[0-9]/i.test(companyId) && !/^(AT|CH|UK|NO|FI|WEB)_/.test(companyId);
}

/**
 * Liest in der structured-content-Datenbank, welche Firmen den chronologischen Abdruck nicht
 * (erneut) brauchen. Eine Person gilt als versorgt, wenn sie ein Bestelldatum oder eine
 * Untergrenze hat, oder wenn der Abdruck der Firma in den letzten ABDRUCK_SPERRE_TAGE gelesen
 * wurde und die Person damals schon gespeichert war (wer danach hinzukam, braucht ihn neu).
 * Gelesen wird ueber to_jsonb, damit die Abfrage auch laeuft, solange die Zusatzspalten noch
 * nicht angelegt sind. Fehler zaehlen als "keine": dann wird geladen.
 */
export async function bestelldatumStandAusBestand(companyIds: string[], abfrage?: Abfrage): Promise<BestelldatumStand> {
  const stand: BestelldatumStand = { vorhanden: new Set(), kuerzlichGelesen: new Set() };
  if (companyIds.length === 0) return stand;
  try {
    const q = abfrage ?? getProducerPool("structured-content");
    const r = (await q.query(
      `SELECT m."companyId",
              bool_and(COALESCE(to_jsonb(m)->>'bestelltAm', to_jsonb(m)->>'bestelltSpaetestens') IS NOT NULL) AS "vorhanden",
              bool_and(COALESCE(to_jsonb(m)->>'bestelltAm', to_jsonb(m)->>'bestelltSpaetestens') IS NOT NULL
                       OR COALESCE((to_jsonb(s)->>'abdruckGelesenAm')::timestamptz > NOW() - make_interval(days => $2::int)
                                   AND m."createdAt" <= (to_jsonb(s)->>'abdruckGelesenAm')::timestamptz, FALSE)) AS "versorgt"
         FROM "ManagingDirector" m
         JOIN "StructuredContent" s ON s."companyId" = m."companyId"
        WHERE m."companyId" = ANY($1::text[])
        GROUP BY m."companyId"`,
      [companyIds, ABDRUCK_SPERRE_TAGE],
    )) as { rows: Array<{ companyId: string; vorhanden: boolean; versorgt: boolean }> };
    for (const z of r.rows) {
      if (z.vorhanden) stand.vorhanden.add(z.companyId);
      else if (z.versorgt) stand.kuerzlichGelesen.add(z.companyId);
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-kurzabruf] Bestand der Bestelldaten nicht lesbar, Abdruck wird fuer alle geladen");
  }
  return stand;
}

/**
 * Firmen, deren Stand wegen fehlender Rollen neu geholt werden soll: mindestens eine
 * gespeicherte Person, ALLEN fehlt die Rolle, und der Stand wurde nicht schon in den letzten
 * ROLLE_SPERRE_TAGE deshalb freigegeben (ein aelterer Producer liefert auch beim zweiten Mal
 * keine Rolle). Firmen ohne gespeicherte Personen zaehlen nicht. Fehler zaehlen als "keine".
 */
export async function rolleFehltImBestand(companyIds: string[], abfrage?: Abfrage): Promise<Set<string>> {
  if (companyIds.length === 0) return new Set();
  try {
    const q = abfrage ?? getProducerPool("structured-content");
    const r = (await q.query(
      `SELECT m."companyId"
         FROM "ManagingDirector" m
         JOIN "StructuredContent" s ON s."companyId" = m."companyId"
        WHERE m."companyId" = ANY($1::text[])
        GROUP BY m."companyId"
       HAVING bool_and(COALESCE(to_jsonb(m)->>'rolle', '') = '')
          AND COALESCE(max((to_jsonb(s)->>'rolleAngefordertAm')::timestamptz) <= NOW() - make_interval(days => $2::int), TRUE)`,
      [companyIds, ROLLE_SPERRE_TAGE],
    )) as { rows: Array<{ companyId: string }> };
    return new Set(r.rows.map((z) => z.companyId));
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "[register-kurzabruf] Bestand der Rollen nicht lesbar, kein Stand wird freigegeben");
    return new Set();
  }
}

/**
 * Stand freigeben, damit der strukturierte Inhalt neu geholt wird, obwohl er frisch ist: die
 * Frische-Markierung der Registerstufe loeschen (wie beim erzwungenen Retry; der Producer
 * holt dann neu, das Tier-Gate laesst das Ergebnis durch) und den Zeitpunkt an der Firma
 * merken. Nur die Registerstufe; alle anderen Stufen bleiben frisch.
 */
export async function standFuerRolleFreigeben(companyIds: string[], gateway: Abfrage = getGatewayPool(), bestand?: Abfrage): Promise<void> {
  if (companyIds.length === 0) return;
  await frischeLoeschen(gateway as Parameters<typeof frischeLoeschen>[0], companyIds, ["structured-content"]);
  const sc = bestand ?? getProducerPool("structured-content");
  await ensureMerkhilfeSchema(sc);
  await sc.query(`UPDATE "StructuredContent" SET "rolleAngefordertAm" = NOW() WHERE "companyId" = ANY($1::text[])`, [companyIds]);
}

/**
 * Den Merker „Rolle angefordert“ wieder loeschen: Fuer die Firma kam kein Lauf zustande
 * (unbekannt, Kontingent, master-data nicht erreichbar). Bliebe der Merker stehen, gaelte der
 * Abruf 30 Tage lang als erledigt und die Rollen wuerden so lange nicht mehr nachgeholt
 * (Pruefung 2026-12-15). Die geloeschte Frische bleibt geloescht: Der naechste Lauf holt neu.
 */
export async function rolleMerkerLoeschen(companyIds: string[], bestand?: Abfrage): Promise<void> {
  if (companyIds.length === 0) return;
  const sc = bestand ?? getProducerPool("structured-content");
  await sc.query(`UPDATE "StructuredContent" SET "rolleAngefordertAm" = NULL WHERE "companyId" = ANY($1::text[])`, [companyIds]);
}

export type BestelldatenZeile = {
  vorname: string;
  nachname: string;
  /**
   * JJJJ-MM-TT oder null. Achtung: In Zeilen aelterer Producer steht 1970-01-01 auch fuer
   * "im Register ohne Geburtsdatum" (behoben an der Quelle am 2026-12-12, Bestand unveraendert).
   */
  geburtsdatum: string | null;
  /** Belegter Tag der Eintragung der Bestellung (JJJJ-MM-TT) oder null. */
  bestelltAm: string | null;
  /**
   * Untergrenze (JJJJ-MM-TT) oder null: fruehester Registerbeleg, an dem die Person in diesem
   * Amt genannt ist; die Bestellung kann frueher liegen. Nur von Bedeutung, wenn bestelltAm
   * fehlt: bestelltAm ?? bestelltSpaetestens.
   */
  bestelltSpaetestens: string | null;
  /**
   * Amt laut chronologischem Abdruck, zu dem bestelltAm und bestelltSpaetestens gehoeren.
   * null = nicht zugeordnet (Daten aelterer Producer). Ein Datum zaehlt nur dann fuer eine
   * Organstellung, wenn hier "organ" steht.
   */
  bestelltAmt: RollenArt | null;
  /** Rolle laut strukturiertem Registerinhalt, Klartext ("Geschäftsführer(in)"; mehrere mit "; "), sonst null. */
  rolle: string | null;
  /** Code der (ersten) Rolle aus der XJustiz-Codeliste gds.rollenbezeichnung, sonst null. */
  rollenCode: string | null;
  /** Grobe Klasse (lib/register-rolle.ts): organ, prokura, sonstige; null = unbekannt. */
  rollenArt: RollenArt | null;
  /**
   * Woher rollenArt stammt: "register" = aus der Rolle des strukturierten Inhalts;
   * "abdruck" = dort steht keine Rolle, der chronologische Abdruck zeigt die Person aber in
   * einem laufenden Amt (bestelltAmt); null = unbekannt.
   */
  rollenArtQuelle: "register" | "abdruck" | null;
};

/**
 * Rolle und Bestelldaten der gespeicherten Personen je Firma, ein Zugriff auf die
 * structured-content-Datenbank. Jede angefragte Firma steht in der Karte, ohne gespeicherte
 * Personen mit leerer Liste. Reihenfolge wie gespeichert. Die Zusatzspalten werden ueber
 * to_jsonb gelesen: fehlen sie noch, sind die Felder null. Wirft, wenn die Datenbank nicht
 * antwortet.
 */
export async function ladeBestelldaten(companyIds: string[], abfrage?: Abfrage): Promise<Map<string, BestelldatenZeile[]>> {
  const ids = [...new Set((companyIds ?? []).filter((id) => typeof id === "string" && id.length > 0))];
  const karte = new Map<string, BestelldatenZeile[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return karte;
  const q = abfrage ?? getProducerPool("structured-content");
  const r = (await q.query(
    `SELECT m."companyId", m."firstName", m."lastName",
            to_char(m."birthDay", 'YYYY-MM-DD') AS "geburtsdatum",
            left(to_jsonb(m)->>'bestelltAm', 10) AS "bestelltAm",
            left(to_jsonb(m)->>'bestelltSpaetestens', 10) AS "bestelltSpaetestens",
            to_jsonb(m)->>'bestelltAmt' AS "bestelltAmt",
            to_jsonb(m)->>'rolle' AS "rolle",
            to_jsonb(m)->>'rollenCode' AS "rollenCode"
       FROM "ManagingDirector" m
      WHERE m."companyId" = ANY($1::text[])
      ORDER BY m."companyId", m.id`,
    [ids],
  )) as {
    rows: Array<{ companyId: string; firstName: string | null; lastName: string | null; geburtsdatum: string | null; bestelltAm: string | null; bestelltSpaetestens: string | null; bestelltAmt: string | null; rolle: string | null; rollenCode: string | null }>;
  };
  for (const z of r.rows) {
    const liste = karte.get(z.companyId);
    if (!liste) continue;
    const rolle = z.rolle?.trim() || null;
    const bestelltAmt = istRollenArt(z.bestelltAmt) ? z.bestelltAmt : null;
    const ausRolle = rollenArtAus(rolle);
    liste.push({
      vorname: z.firstName ?? "",
      nachname: z.lastName ?? "",
      geburtsdatum: z.geburtsdatum ?? null,
      bestelltAm: z.bestelltAm ?? null,
      bestelltSpaetestens: z.bestelltSpaetestens ?? null,
      bestelltAmt,
      rolle,
      rollenCode: z.rollenCode?.trim() || null,
      // Ohne Rolle aus dem strukturierten Inhalt darf das laufende Amt des Abdrucks einspringen.
      rollenArt: ausRolle ?? bestelltAmt,
      rollenArtQuelle: ausRolle ? "register" : bestelltAmt ? "abdruck" : null,
    });
  }
  return karte;
}

const STANDARD: RegisterKurzabrufAbhaengigkeiten = {
  anstossen: kurzwegAnstossen,
  bestelldatumStand: (ids) => bestelldatumStandAusBestand(ids),
  rolleFehlt: (ids) => rolleFehltImBestand(ids),
  standFreigeben: (ids) => standFuerRolleFreigeben(ids),
  rolleMerkerZuruecknehmen: (ids) => rolleMerkerLoeschen(ids),
  neueId: () => randomUUID(),
};

/** Marker eines Laufs aus den beiden Schaltern. */
export function kurzabrufMarker(o: { mitGesellschafterliste: boolean; mitBestelldatum: boolean }): KurzwegMarker[] {
  return [...(o.mitBestelldatum ? (["bestelldatum"] as const) : []), ...(o.mitGesellschafterliste ? [] : (["ohne-gesellschafterliste"] as const))];
}

/**
 * Register-Kurzabruf fuer eine Firmenliste anstossen. Legt einen Vorgang an (oder erweitert
 * `transactionId`) und veroeffentlicht je Firma nur den Register-Trigger. Schreibt nichts
 * ausser dem Vorgang in master-data (und, mit mitRolle, der Freigabe des Stands); die
 * Ergebnisse kommen wie bei jedem Registerlauf ueber den Persist-Bus (StructuredContent,
 * ManagingDirector mit Rolle und Bestelldaten, Gesellschafterliste) und lassen sich mit
 * ladeBestelldaten lesen.
 *
 * Wirft, wenn master-data nicht erreichbar ist oder den Nutzer nicht kennt; Firmen aus schon
 * gesendeten Buendeln sind dann angestossen (der Fehlertext nennt den Vorgang).
 */
export async function registerKurzabrufAnstossen(
  e: RegisterKurzabrufEingabe,
  abh: Partial<RegisterKurzabrufAbhaengigkeiten> = {},
): Promise<RegisterKurzabrufErgebnis> {
  const d = { ...STANDARD, ...abh };
  if (!e.tenantId || !e.actorId) throw new Error("registerKurzabrufAnstossen: tenantId und actorId sind Pflicht");
  const alle = [...new Set((e.companyIds ?? []).filter((id) => typeof id === "string" && id.trim().length > 2).map((id) => id.trim()))];
  if (alle.length > KURZABRUF_MAX_FIRMEN) throw new Error(`registerKurzabrufAnstossen: hoechstens ${KURZABRUF_MAX_FIRMEN} Firmen je Aufruf (${alle.length} uebergeben)`);
  const firmen = alle.filter(istDeutscheRegisterfirma);
  const transactionId = e.transactionId?.trim() || `register-kurzabruf:${d.neueId()}`;
  const ergebnis: RegisterKurzabrufErgebnis = {
    transactionId,
    angestossen: [],
    geparkt: [],
    unbekannt: [],
    nichtUnterstuetzt: alle.filter((id) => !istDeutscheRegisterfirma(id)),
    mitBestelldatum: [],
    bestelldatumVorhanden: [],
    abdruckKuerzlichGelesen: [],
    rolleNeuGeholt: [],
    markerUebernommen: true,
  };
  if (firmen.length === 0) return ergebnis;

  // Rolle sicherstellen: Stand freigeben, BEVOR der Ausloeser hinausgeht (der Producer prueft
  // die Frische beim Empfang). Scheitert das, laeuft der Kurzabruf ohne Freigabe weiter.
  if (e.mitRolle) {
    try {
      const fehlt = await d.rolleFehlt(firmen);
      const offen = firmen.filter((id) => fehlt.has(id));
      if (offen.length > 0) {
        await d.standFreigeben(offen);
        ergebnis.rolleNeuGeholt = offen;
      }
    } catch (err) {
      logger.warn({ transactionId, err: err instanceof Error ? err.message : String(err) }, "[register-kurzabruf] Stand nicht freigegeben, Rollen werden in diesem Lauf nicht nachgeholt");
    }
  }

  // Bestelldatum nur dort verlangen, wo es fehlt und der Abdruck nicht gerade erst gelesen
  // wurde: jede vermiedene Abfrage zaehlt im Stundenbudget.
  const stand: BestelldatumStand = e.mitBestelldatum && !e.bestelldatumErneut ? await d.bestelldatumStand(firmen) : { vorhanden: new Set(), kuerzlichGelesen: new Set() };
  const gruppen: Array<{ ids: string[]; marker: KurzwegMarker[] }> = [];
  if (e.mitBestelldatum) {
    const mit = firmen.filter((id) => !stand.vorhanden.has(id) && !stand.kuerzlichGelesen.has(id));
    const ohne = firmen.filter((id) => stand.vorhanden.has(id) || stand.kuerzlichGelesen.has(id));
    ergebnis.bestelldatumVorhanden = firmen.filter((id) => stand.vorhanden.has(id));
    ergebnis.abdruckKuerzlichGelesen = firmen.filter((id) => !stand.vorhanden.has(id) && stand.kuerzlichGelesen.has(id));
    if (mit.length > 0) gruppen.push({ ids: mit, marker: kurzabrufMarker({ mitGesellschafterliste: e.mitGesellschafterliste, mitBestelldatum: true }) });
    if (ohne.length > 0) gruppen.push({ ids: ohne, marker: kurzabrufMarker({ mitGesellschafterliste: e.mitGesellschafterliste, mitBestelldatum: false }) });
  } else {
    gruppen.push({ ids: firmen, marker: kurzabrufMarker({ mitGesellschafterliste: e.mitGesellschafterliste, mitBestelldatum: false }) });
  }

  // Kam fuer eine Firma mit eben gesetztem Merker kein Lauf zustande, den Merker zuruecknehmen.
  const merkerOhneLaufZurueck = async (): Promise<void> => {
    const ohneLauf = ergebnis.rolleNeuGeholt.filter((id) => !ergebnis.angestossen.includes(id));
    if (ohneLauf.length === 0) return;
    ergebnis.rolleNeuGeholt = ergebnis.rolleNeuGeholt.filter((id) => ergebnis.angestossen.includes(id));
    try {
      await d.rolleMerkerZuruecknehmen(ohneLauf);
    } catch (err) {
      logger.warn({ transactionId, err: err instanceof Error ? err.message : String(err) }, "[register-kurzabruf] Merker „Rolle angefordert“ nicht zurueckgenommen");
    }
  };

  const name = (e.vorgangName?.trim() || "Registerabruf").slice(0, 200);
  for (const g of gruppen) {
    for (let i = 0; i < g.ids.length; i += BUENDEL) {
      const ids = g.ids.slice(i, i + BUENDEL);
      let a: Anstoss;
      try {
        a = await d.anstossen({ tenantId: e.tenantId, userId: e.actorId, transaction: { id: transactionId, name }, companyIds: ids, marker: g.marker, ...(e.zweck ? { zweck: e.zweck } : e.vorpruefung ? { zweck: "vorpruefung" as const } : {}) });
      } catch (err) {
        await merkerOhneLaufZurueck();
        throw new Error(`Register-Kurzabruf ${transactionId}: Anstoss fehlgeschlagen nach ${ergebnis.angestossen.length} angestossenen Firmen (${err instanceof Error ? err.message : String(err)})`);
      }
      ergebnis.angestossen.push(...(a.angestossen ?? []));
      ergebnis.geparkt.push(...(a.geparkt ?? []));
      ergebnis.unbekannt.push(...(a.unbekannt ?? []));
      // master-data bestaetigt die uebernommenen Marker; fehlt die Angabe, sind sie nicht angekommen.
      const bestaetigt = g.marker.every((m) => (a.marker ?? []).includes(m));
      if (!bestaetigt) ergebnis.markerUebernommen = false;
      else if (g.marker.includes("bestelldatum")) ergebnis.mitBestelldatum.push(...(a.angestossen ?? []));
    }
  }
  await merkerOhneLaufZurueck();
  if (!ergebnis.markerUebernommen) {
    logger.warn({ transactionId, tenantId: e.tenantId }, "[register-kurzabruf] master-data hat die Zusatz-Marker nicht bestaetigt: Laeufe ohne Bestelldatum und mit Gesellschafterliste");
  }
  logger.info(
    {
      transactionId,
      tenantId: e.tenantId,
      angestossen: ergebnis.angestossen.length,
      geparkt: ergebnis.geparkt.length,
      unbekannt: ergebnis.unbekannt.length,
      nichtUnterstuetzt: ergebnis.nichtUnterstuetzt.length,
      mitBestelldatum: ergebnis.mitBestelldatum.length,
      bestelldatumVorhanden: ergebnis.bestelldatumVorhanden.length,
      abdruckKuerzlichGelesen: ergebnis.abdruckKuerzlichGelesen.length,
      rolleNeuGeholt: ergebnis.rolleNeuGeholt.length,
      mitGesellschafterliste: e.mitGesellschafterliste,
    },
    "[register-kurzabruf] angestossen",
  );
  return ergebnis;
}

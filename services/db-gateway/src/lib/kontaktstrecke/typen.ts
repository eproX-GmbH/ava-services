// Kontaktstrecke (docs/PLAN_KONTAKTSTRECKE.md): Formen als zod-Schemata. Die Desktop-Seite
// fuehrt dieselben Formen als Typen (services/desktop/src/shared/kontaktstrecke-types.ts);
// beide zusammen pflegen. Allgemein gehalten: Kanaele, Stufen, Kriterien und Gewichte sind
// Einstellung je Strecke.

import { z } from "@hono/zod-openapi";

const kurzname = z.string().trim().min(1).max(40).regex(/^[a-z0-9][a-z0-9_.-]*$/, "nur Kleinbuchstaben, Ziffern, Punkt, Binde- und Unterstrich");
const datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum als JJJJ-MM-TT");

export const LEAD_STATUS = ["pruefung", "pruefliste", "ausgeschieden", "bereit", "aktiv", "pausiert", "gestoppt", "abgeschlossen"] as const;
export const ANTWORT_KLASSEN = ["interesse", "einwand", "spaeter", "absage", "widerspruch", "abwesenheit", "unklar"] as const;
export const WIRKUNGEN = ["nichts", "stoppen", "pausieren", "verschieben", "pruefliste", "sperren"] as const;
export const SPERR_ARTEN = ["widerspruch", "absage", "pause", "kunde", "manuell"] as const;
export const VORGANG_ZUSTAENDE = ["freigegeben", "uebergeben", "bestaetigt", "fehler"] as const;
export const KONTAKTGRUNDLAGEN = ["einwilligung", "bestandskunde", "anfrage", "mutmasslich", "keine"] as const;
export const VERGLEICHE = ["gleich", "ungleich", "mindestens", "hoechstens", "groesser", "kleiner", "enthaelt", "enthaelt_nicht", "in", "nicht_in", "vorhanden"] as const;

export type LeadStatus = (typeof LEAD_STATUS)[number];
export type AntwortKlasse = (typeof ANTWORT_KLASSEN)[number];
export type Wirkung = (typeof WIRKUNGEN)[number];

export const WIRKUNG_STANDARD: Record<AntwortKlasse, Wirkung> = {
  interesse: "stoppen",
  einwand: "pruefliste",
  spaeter: "pausieren",
  absage: "stoppen",
  widerspruch: "sperren",
  abwesenheit: "verschieben",
  unklar: "pruefliste",
};

export const ERLEDIGT_STANDARD: Record<string, string[]> = {
  mail: ["gesendet"],
  linkedin: ["angefragt", "gesendet"],
  brief: ["uebergeben", "zugestellt"],
  telefon: ["ergebnis"],
};
export const ERLEDIGT_SONST = ["gesendet", "erledigt"];

export const StufeShape = z.object({
  id: kurzname,
  name: z.string().trim().min(1).max(80),
  kanal: kurzname,
  ausfuehrung: z.enum(["mensch", "ava"]),
  nach: kurzname.nullable(),
  warteTage: z.number().int().min(0).max(365),
  /** Wie die Wartezeit zaehlt. Kalendertage enden trotzdem an einem Arbeitstag der Strecke. Standard: Arbeitstage. */
  warteArt: z.enum(["arbeitstage", "kalendertage"]).optional(),
  ausloeser: kurzname.optional(),
  erledigtDurch: z.array(kurzname).max(10).optional(),
  braucht: z.array(z.enum(["email", "linkedin", "telefon", "anschrift"])).max(4).optional(),
  optional: z.boolean().optional(),
  /** Was geschieht, wenn eine benoetigte Angabe fehlt; geht `optional` vor. warten = der Lead bleibt in der Strecke, die Stufe wird taeglich neu geprueft. */
  ohneAngabe: z.enum(["pruefliste", "auslassen", "warten"]).optional(),
  grundlagePflicht: z.boolean().optional(),
  workflowId: z.string().trim().max(80).optional(),
  /** Kennung der Vorlage, die beim ausfuehrenden Dienst angelegt ist (z. B. ein Brief in Versendio). */
  dienstVorlageId: z.string().trim().min(1).max(120).optional(),
  /** Wie oft eine Stufe nach „nicht erreicht“ erneut faellig wird (Standard 2). */
  wiederholungen: z.number().int().min(0).max(10).optional(),
  /** Arbeitstage bis zum naechsten Versuch (Standard 2). */
  wiederholungAbstand: z.number().int().min(1).max(60).optional(),
});
export type Stufe = z.infer<typeof StufeShape>;

export const KriteriumShape = z.object({
  id: kurzname,
  feld: z.string().trim().min(1).max(80),
  vergleich: z.enum(VERGLEICHE),
  wert: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)]).optional(),
  muss: z.boolean(),
  name: z.string().trim().max(120).optional(),
});
export type Kriterium = z.infer<typeof KriteriumShape>;

export const KriteriumErgebnisShape = z.object({
  id: z.string(),
  feld: z.string(),
  name: z.string().optional(),
  muss: z.boolean(),
  status: z.enum(["erfuellt", "nicht_erfuellt", "unbekannt"]),
  wert: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  quelle: z.string().max(300).optional(),
  quelleUrl: z.string().max(600).optional(),
  geschaeftsjahr: z.number().int().optional(),
  geprueftAm: z.string(),
  hinweis: z.string().max(400).optional(),
  /** Der Wert ist nur eine Grenze (z. B. „mindestens 5 Jahre“). */
  grenze: z.enum(["mindestens", "hoechstens"]).optional(),
});
export type KriteriumErgebnis = z.infer<typeof KriteriumErgebnisShape>;

export const ScoringShape = z.object({
  dimensionen: z
    .array(z.object({ id: kurzname, name: z.string().trim().min(1).max(80), gewicht: z.number().min(0).max(100), formel: z.string().trim().min(1).max(600) }))
    .max(12),
  mindestScore: z.number().min(0).max(100).optional(),
});

const wirkungenShape = z.record(z.enum(ANTWORT_KLASSEN), z.enum(WIRKUNGEN));

/** Woher neue Kandidaten einer Strecke kommen. Heute: Registerfirmen mit Sitz im Umkreis eines Orts. */
export const ZufuhrShape = z.object({
  art: z.literal("register"),
  near: z.string().trim().min(2).max(80),
  radiusKm: z.number().min(1).max(200).default(30),
  country: z.enum(["DE", "AT", "CH"]).default("DE"),
  /** So viele Leads sollen hoechstens gleichzeitig in Pruefung stehen (Standard: doppeltes Tagesziel, mindestens 20). */
  inPruefung: z.number().int().min(1).max(300).optional(),
});
export type Zufuhr = z.infer<typeof ZufuhrShape>;

/** Wie weit die Suche nach Kandidaten gekommen ist. */
export interface ZufuhrStand {
  /** Letzte gepruefte Firma (Fortsetzung dahinter). */
  nach?: string | null;
  /** Bisher angesehene Firmen in diesem Durchgang. */
  angesehen?: number;
  zuletzt?: string;
  /** Der Umkreis ist durchgesehen; ein neuer Durchgang beginnt fruehestens nach 30 Tagen. */
  erschoepftAm?: string | null;
}

/** Zuschaltbare Zusaetze einer Strecke; ohne Angabe ist keiner an. */
export const OptionenShape = z.object({
  /** Leads der laufenden Strecke treten in die LinkedIn-Watchlist des Mitglieds ein und beim Ende wieder aus. */
  linkedinBeobachten: z.boolean().optional(),
  /** Nimmt die Person die Kontaktanfrage an, werden die offenen Stufen der anderen Kanaele angehalten. */
  annahmeHaeltAn: z.boolean().optional(),
});

export const StreckeEingabe = z.object({
  name: z.string().trim().min(2).max(80),
  beschreibung: z.string().trim().max(600).nullable().optional(),
  aktiv: z.boolean().optional(),
  stufen: z.array(StufeShape).min(1).max(20),
  kriterien: z.array(KriteriumShape).max(40).optional(),
  scoring: ScoringShape.nullable().optional(),
  tagesziel: z.number().int().min(1).max(500).nullable().optional(),
  arbeitstage: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  wirkungen: wirkungenShape.nullable().optional(),
  abwesenheitTage: z.number().int().min(1).max(60).nullable().optional(),
  zufuhr: ZufuhrShape.nullable().optional(),
  /** Woher die Ansprechpartner kommen: Personen des Registerblatts (Standard) oder Kontakte der Firma. */
  ansprechpartner: z.enum(["register", "kontakte"]).optional(),
  /** Nicht genannt = bleiben, wie sie sind; das gilt auch fuer jeden einzelnen Zusatz. {} schaltet alle ab. */
  optionen: OptionenShape.optional(),
});
export type StreckeEingabeT = z.infer<typeof StreckeEingabe>;

export const StreckeShape = z.object({
  id: z.string(),
  name: z.string(),
  beschreibung: z.string().nullable(),
  aktiv: z.boolean(),
  stufen: z.array(StufeShape),
  kriterien: z.array(KriteriumShape),
  scoring: ScoringShape.nullable(),
  tagesziel: z.number().int().nullable(),
  arbeitstage: z.array(z.number().int()),
  wirkungen: wirkungenShape.nullable(),
  abwesenheitTage: z.number().int().nullable(),
  zufuhr: ZufuhrShape.nullable(),
  ansprechpartner: z.enum(["register", "kontakte"]),
  optionen: OptionenShape,
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Strecke = z.infer<typeof StreckeShape>;

export const StufenStandShape = z.object({
  faelligAb: datum.optional(),
  vorbereitetAm: datum.optional(),
  erledigtAm: datum.optional(),
  uebersprungenAm: datum.optional(),
  grund: z.string().max(200).optional(),
  versuche: z.number().int().optional(),
  /** Seit wann die Stufe auf eine fehlende Angabe wartet (Grund in `grund`), und wann zuletzt nachgesehen wurde. */
  wartetSeit: datum.optional(),
  geprueftAm: datum.optional(),
});
export type StufenStand = z.infer<typeof StufenStandShape>;
export type Stand = Record<string, StufenStand>;

export const LeadShape = z.object({
  id: z.string(),
  streckeId: z.string(),
  companyId: z.string(),
  companyName: z.string().nullable(),
  personId: z.string().nullable(),
  personName: z.string().nullable(),
  /** true = der Lead gilt genau dieser Person; false = Firmen-Lead, den Ansprechpartner waehlt die Pruefung. */
  personGebunden: z.boolean(),
  zustaendig: z.string(),
  zustaendigName: z.string().nullable(),
  status: z.enum(LEAD_STATUS),
  stand: z.record(z.string(), StufenStandShape),
  pausiertBis: z.string().nullable(),
  stoppGrund: z.string().nullable(),
  pruefung: z.array(KriteriumErgebnisShape).nullable(),
  pruefStand: z
    .object({
      /** Je Stufe: wann die Datenquelle zuletzt angestossen wurde (ISO) und wie oft. */
      angestossen: z.record(z.string(), z.object({ am: z.string(), versuche: z.number().int() })).optional(),
      zuletzt: z.string().optional(),
      /** Der letzte Abruf scheiterte am Monatskontingent (ISO). */
      geparktAm: z.string().optional(),
      urteil: z.string().optional(),
      begruendung: z.string().optional(),
    })
    .nullable(),
  score: z.number().nullable(),
  interesse: z.number().nullable(),
  kontaktgrundlage: z.record(z.string(), z.enum(KONTAKTGRUNDLAGEN)).nullable(),
  aktivAb: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Lead = z.infer<typeof LeadShape>;

export const LeadAnlegen = z.object({
  streckeId: z.string().min(1),
  companyId: z.string().trim().min(1).max(120),
  companyName: z.string().trim().max(240).optional(),
  personId: z.string().trim().max(120).optional(),
  personName: z.string().trim().max(160).optional(),
  status: z.enum(["pruefung", "pruefliste", "ausgeschieden", "bereit", "aktiv"]).optional(),
  pruefung: z.array(KriteriumErgebnisShape).max(60).optional(),
  score: z.number().min(0).max(100).optional(),
  kontaktgrundlage: z.record(kurzname, z.enum(KONTAKTGRUNDLAGEN)).optional(),
  stoppGrund: z.string().trim().max(200).optional(),
});

export const LeadAendern = z.object({
  status: z.enum(LEAD_STATUS).optional(),
  pausiertBis: datum.nullable().optional(),
  stoppGrund: z.string().trim().max(200).nullable().optional(),
  zustaendig: z.string().trim().min(1).max(120).optional(),
  personId: z.string().trim().max(120).nullable().optional(),
  personName: z.string().trim().max(160).nullable().optional(),
  pruefung: z.array(KriteriumErgebnisShape).max(60).nullable().optional(),
  score: z.number().min(0).max(100).nullable().optional(),
  kontaktgrundlage: z.record(kurzname, z.enum(KONTAKTGRUNDLAGEN)).nullable().optional(),
});

export const AktivitaetMeldung = z.object({
  kanal: kurzname,
  ereignis: kurzname,
  stufe: kurzname.optional(),
  klasse: z.enum(ANTWORT_KLASSEN).optional(),
  ergebnis: z.string().trim().max(60).optional(),
  zeitpunkt: z.string().datetime({ offset: true }).optional(),
  erfasstVon: z.enum(["ava", "mitglied", "dienst"]).optional(),
  beleg: z.string().trim().max(300).optional(),
  notiz: z.string().trim().max(4000).optional(),
  daten: z.record(z.string(), z.unknown()).optional(),
  wiedervorlage: datum.optional(),
});
export type Meldung = z.infer<typeof AktivitaetMeldung>;

export const AktivitaetShape = z.object({
  id: z.string(),
  leadId: z.string(),
  companyId: z.string(),
  personId: z.string().nullable(),
  kanal: z.string(),
  ereignis: z.string(),
  stufe: z.string().nullable(),
  klasse: z.string().nullable(),
  ergebnis: z.string().nullable(),
  zeitpunkt: z.string(),
  erfasstVon: z.string(),
  actorId: z.string(),
  verfasser: z.string().nullable(),
  beleg: z.string().nullable(),
  notiz: z.string().nullable(),
  daten: z.record(z.string(), z.unknown()).nullable(),
});

export const SperreShape = z.object({
  id: z.string(),
  companyId: z.string().nullable(),
  companyName: z.string().nullable(),
  personId: z.string().nullable(),
  personName: z.string().nullable(),
  adresse: z.boolean(),
  art: z.enum(SPERR_ARTEN),
  kanal: z.string().nullable(),
  bis: z.string().nullable(),
  grund: z.string().nullable(),
  quelle: z.string().nullable(),
  actorId: z.string(),
  createdAt: z.string(),
});

export const SperreAnlegen = z
  .object({
    companyId: z.string().trim().max(120).optional(),
    companyName: z.string().trim().max(240).optional(),
    personId: z.string().trim().max(120).optional(),
    personName: z.string().trim().max(160).optional(),
    email: z.string().trim().email().max(254).optional(),
    art: z.enum(SPERR_ARTEN),
    kanal: kurzname.optional(),
    bis: datum.optional(),
    grund: z.string().trim().max(400).optional(),
    quelle: z.string().trim().max(120).optional(),
  })
  .refine((s) => Boolean(s.companyId || s.personId || s.email), { message: "Firma, Person oder Adresse angeben." });

export const SperrePruefen = z.object({
  companyId: z.string().trim().max(120).optional(),
  personId: z.string().trim().max(120).optional(),
  email: z.string().trim().max(254).optional(),
  kanal: kurzname.optional(),
});

export const VorgangShape = z.object({
  id: z.string(),
  leadId: z.string().nullable(),
  companyId: z.string().nullable(),
  kanal: z.string(),
  schluessel: z.string(),
  zustand: z.enum(VORGANG_ZUSTAENDE),
  beleg: z.string().nullable(),
  fehler: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

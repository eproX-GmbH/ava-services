// Kontaktstrecke: Schritte sehen und festhalten, fuer beide Oberflaechen dieser AVA.
// Das Fenster fragt ueber IPC (ipc/kontaktstrecke.ts), die Web-App ueber den App-Kanal
// (core/relais/app-kanal.ts). Eine Stelle, damit beide Wege dieselben Eingaben zulassen
// und dasselbe festhalten (wie heute/eingabe.ts fuer die Heute-Liste). Ohne Electron.
//
// Was aus einer Oberflaeche kommt, ist ungeprueft: Jede Eingabe laeuft durch yup,
// Unbekanntes faellt weg. Festgehalten wird immer als Mitglied; Beleg, Zeitpunkt und
// freie Daten vergibt nie die Oberflaeche.

import * as yup from "yup";
import { gatewayText, type StreckenClient } from "../kontaktstrecke/client";
import { ANRUF_ERGEBNISSE, ANTWORT_KLASSEN, type KontaktAktivitaet, type Kontaktstrecke } from "../../shared/kontaktstrecke-types";
import {
  ereignisName,
  ergebnisName,
  erledigtEreignisse,
  gross,
  kanalName,
  vorbereitetAus,
  vorbereitetAusDaten,
  wirkungSatz,
  type StreckenAntwort,
  type StreckenFaellig,
  type StreckenFaelligEintrag,
  type StreckenMeldeErgebnis,
} from "../../shared/kontaktstrecke-ansicht";

// ---- Geprueft wird hier (beide Wege) -------------------------------------------

const KURZNAME = /^[a-z0-9][a-z0-9_.-]*$/;
const DATUM = /^\d{4}-\d{2}-\d{2}$/;
export const kurzname = () => yup.string().trim().max(40).matches(KURZNAME, "ungültiger Kurzname");
export const datum = () => yup.string().trim().matches(DATUM, "Datum als JJJJ-MM-TT");
export const kennung = () => yup.string().trim().min(1).max(120);

const faelligFilterSchema = yup.object({
  streckeId: kennung().optional(),
  stufe: kurzname().optional(),
  zustand: yup.string().oneOf(["vorbereiten", "warten"]).optional(),
  limit: yup.number().integer().min(1).max(500).optional(),
  mitVorbereitetem: yup.boolean().optional(),
});

/** Fuer so viele wartende Leads je Laden wird das Vorbereitete nachgeholt (je Lead eine Abfrage). */
const VORBEREITET_MAX = 50;
const VORBEREITET_GLEICHZEITIG = 6;

const meldungSchema = yup.object({
  kanal: kurzname().required(),
  ereignis: kurzname().required(),
  stufe: kurzname().optional(),
  klasse: yup.string().oneOf([...ANTWORT_KLASSEN]).optional(),
  ergebnis: yup.string().trim().max(60).optional(),
  wiedervorlage: datum().optional(),
  notiz: yup.string().trim().max(4000).optional(),
});

export function pruefe<T>(schema: yup.Schema<T>, roh: unknown): T {
  return schema.validateSync(roh ?? undefined, { stripUnknown: true, abortEarly: true });
}

/** Leere Zeichenketten aus Formularfeldern sind „nicht angegeben“. */
export function ohneLeere<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as T;
}

// Zusaetze, die der Gateway-Client fuer das Modell an Fehlertexte haengt (Rat je Status).
// In der Oberflaeche steht nur die Meldung selbst.
const MODELL_RAT = /\s*(?:Nicht gefunden: (?:Die Firma ist nicht|pruefe die ID)|Kein Zugriff: die Funktion|Kontingent erschoepft: dem Nutzer|Ungueltige Eingabe: die Meldung|Serverfehler: einmal erneut)[\s\S]*$/;

/** Fehler als Satz fuer die Oberflaeche, dazu der HTTP-Status der Gegenstelle, wenn es einen gab. */
export function fehlerFuerOberflaeche(err: unknown): { error: string; status?: number } {
  if (err instanceof yup.ValidationError) return { error: err.errors[0] ?? "Die Eingabe ist unvollständig.", status: 400 };
  const roh = err instanceof Error ? err.message : String(err);
  if (/^not signed in/i.test(roh)) return { error: "Du bist nicht angemeldet.", status: 401 };
  if (/^Server nicht erreichbar/.test(roh)) return { error: "Der Server ist gerade nicht erreichbar. Prüf deine Internetverbindung und versuch es noch einmal." };
  const m = /^gateway (\d{3})\b/.exec(roh);
  const status = m ? Number(m[1]) : undefined;
  const text = gatewayText(err).replace(MODELL_RAT, "").replace(/^gateway \d{3}:?\s*/, "").trim();
  if (text) return { error: text, ...(status ? { status } : {}) };
  const ersatz =
    status === 404
      ? "Das gibt es nicht (mehr)."
      : status === 403
        ? "Dafür fehlt dir die Berechtigung."
        : status === 429
          ? "Das Kontingent ist ausgeschöpft."
          : status !== undefined && status >= 500
            ? "Der Server hat gerade ein Problem. Versuch es gleich noch einmal."
            : "Das hat nicht geklappt. Versuch es noch einmal.";
  return { error: ersatz, ...(status ? { status } : {}) };
}

/**
 * Organisations-Vorgabe pruefen, ausfuehren, Fehler in Text wandeln. Ist der Bereich
 * abgeschaltet, laeuft `fn` gar nicht erst (nichts wird gelesen, nichts festgehalten).
 */
export async function streckenAntwort<T>(erlaubt: () => boolean, fn: () => Promise<T>): Promise<StreckenAntwort<T>> {
  if (!erlaubt()) return { error: "Dieser Bereich ist in deiner Organisation abgeschaltet.", status: 403 };
  try {
    return { daten: await fn() };
  } catch (err) {
    return fehlerFuerOberflaeche(err);
  }
}

export interface StreckenSchritte {
  /** Was heute dran ist; fuer wartende Zeilen mit dem Vorbereiteten. */
  faellig(filter: unknown): Promise<StreckenFaellig>;
  /** Schritt festhalten: Bestaetigung aus einer Oberflaeche, immer als Mitglied erfasst. */
  melden(leadId: unknown, meldung: unknown): Promise<StreckenMeldeErgebnis>;
}

export function streckenSchritte(client: StreckenClient, deps: { sperrenGeaendert?: () => void } = {}): StreckenSchritte {
  return {
    // Fuer Zeilen, die auf den Menschen warten, kommt das Vorbereitete mit (Text zum
    // Kopieren, Link, Dokument): Es steht in der letzten Aktivitaet „entwurf“ der Stufe,
    // deshalb je Lead eine Abfrage des Verlaufs, hoechstens VORBEREITET_MAX je Laden.
    async faellig(filter) {
      const f = pruefe(faelligFilterSchema, filter ?? {});
      const r = await client.faellig({
        ...(f.streckeId ? { streckeId: f.streckeId } : {}),
        ...(f.stufe ? { stufe: f.stufe } : {}),
        ...(f.zustand ? { zustand: f.zustand as "vorbereiten" | "warten" } : {}),
        limit: f.limit ?? 200,
        ...(f.mitVorbereitetem === false ? {} : { mitEntwurf: true }),
      });
      if (f.mitVorbereitetem === false) return r;
      // Die Gegenstelle liefert den Entwurf je wartendem Schritt mit; nur eine aeltere tut es nicht.
      const wartend = r.items.filter((x) => x.zustand === "warten");
      if (wartend.length === 0 || wartend.some((x) => x.entwurf !== undefined)) {
        return {
          heute: r.heute,
          items: r.items.map(({ entwurf, ...x }) => (x.zustand === "warten" ? { ...x, vorbereitet: entwurf ? vorbereitetAusDaten(entwurf.daten, entwurf.zeitpunkt) : null } : x)),
        };
      }
      const leadIds = [...new Set(r.items.filter((x) => x.zustand === "warten").map((x) => x.lead.id))].slice(0, VORBEREITET_MAX);
      const verlauf = new Map<string, KontaktAktivitaet[]>();
      for (let i = 0; i < leadIds.length; i += VORBEREITET_GLEICHZEITIG) {
        await Promise.all(
          leadIds.slice(i, i + VORBEREITET_GLEICHZEITIG).map(async (id) => {
            try {
              verlauf.set(id, (await client.lead(id)).aktivitaeten);
            } catch {
              // Die Zeile bleibt ohne Vorbereitetes; die Liste selbst soll daran nicht scheitern.
            }
          }),
        );
      }
      return {
        heute: r.heute,
        items: r.items.map((x) => {
          const a = x.zustand === "warten" ? verlauf.get(x.lead.id) : undefined;
          return a ? { ...x, vorbereitet: vorbereitetAus(a, x.stufe) } : x;
        }),
      };
    },

    async melden(leadId, meldung) {
      const id = pruefe(kennung().required(), leadId);
      const m = pruefe(meldungSchema, ohneLeere((meldung ?? {}) as Record<string, unknown>));
      const r = await client.melde(id, {
        kanal: m.kanal,
        ereignis: m.ereignis,
        ...(m.stufe ? { stufe: m.stufe } : {}),
        ...(m.klasse ? { klasse: m.klasse as (typeof ANTWORT_KLASSEN)[number] } : {}),
        ...(m.ergebnis ? { ergebnis: m.ergebnis } : {}),
        ...(m.wiedervorlage ? { wiedervorlage: m.wiedervorlage } : {}),
        ...(m.notiz ? { notiz: m.notiz } : {}),
        erfasstVon: "mitglied",
      });
      if (r.fortschritt.gesperrt) deps.sperrenGeaendert?.();
      return { lead: r.lead, neu: r.neu, fortschritt: r.fortschritt };
    },
  };
}

// ---- Web-App (App-Kanal) --------------------------------------------------------
// Die Web-App zeigt nur, was auf den Menschen wartet, und bestaetigt es. Sie bekommt
// eine schlanke Form: je Schritt die Leads mit dem Vorbereiteten, dazu fertig beschriftet,
// womit sich der Schritt erledigen laesst. Welche Ereignisse das sind, folgt aus der
// Strecke (erledigtEreignisse); die Web-App kennt keine Kanaele und keine Ereignisse.

/** So viele wartende Zeilen gehen je Abruf an die Web-App. */
const APP_ZEILEN = 100;
/** Zeichen aller vorbereiteten Texte je Antwort; das Relais traegt hoechstens 6 MB je Nachricht. */
const APP_TEXT_ZEICHEN = 1_500_000;

const appFilterSchema = yup.object({
  streckeId: kennung().optional(),
  limit: yup.number().integer().min(1).max(200).optional(),
});

const appAuslassenSchema = yup.object({
  leadId: kennung().required(),
  kanal: kurzname().required(),
  stufe: kurzname().required(),
  grund: yup.string().trim().min(1, "Bitte einen Grund angeben.").max(200).required("Bitte einen Grund angeben."),
});

export interface AppStreckenLead {
  leadId: string;
  companyId: string;
  companyName: string | null;
  personName: string | null;
  /** Seit wann der Schritt dran ist (JJJJ-MM-TT). */
  faelligAb: string;
  /** Bisherige Versuche (z. B. Anrufe ohne Erreichen). */
  versuche: number;
  vorbereitet: {
    /** Text zum Kopieren. */
    entwurf?: string;
    /** Profil oder Beitrag, nur http(s). */
    link?: string;
    /** Ein Dokument liegt auf dem Geraet dieser AVA (nur dort zu oeffnen). */
    dokument?: true;
    /** Der Text passte nicht mehr in die Antwort; er steht in der Desktop-App. */
    textFehlt?: true;
    am?: string;
  } | null;
}

export interface AppStreckenSchritt {
  streckeId: string;
  stufe: { id: string; name: string; kanal: string; kanalText: string; ausfuehrung: "mensch" | "ava" };
  /** Bestaetigungen ohne weitere Angabe. Leer, wenn AVA den Schritt ausfuehrt. */
  ereignisse: Array<{ ereignis: string; text: string }>;
  /** Gespraechsergebnisse, wenn der Schritt mit einem Ergebnis endet (Ereignis „ergebnis“). */
  ergebnisse: Array<{ ergebnis: string; text: string }>;
  leads: AppStreckenLead[];
}

export interface AppStreckenHeute {
  /** Heutiges Datum der Gegenstelle (JJJJ-MM-TT). */
  heute: string;
  /** Der Bereich ist in der Organisation abgeschaltet: nichts anzeigen. */
  abgeschaltet?: true;
  strecken: Array<{ id: string; name: string; aktiv: boolean }>;
  schritte: AppStreckenSchritt[];
  /** Es warten mehr Zeilen, als in eine Antwort gehen. */
  gekuerzt: boolean;
}

export interface AppStreckenMeldeErgebnis {
  /** false = dieser Beleg war schon festgehalten. */
  neu: boolean;
  fortschritt: StreckenMeldeErgebnis["fortschritt"];
  /** Was das Festhalten bewirkt hat, als Satz; null, wenn es nur weitergeht. */
  satz: string | null;
}

export interface AppStrecken {
  faellig(daten: unknown): Promise<StreckenAntwort<AppStreckenHeute>>;
  melden(daten: unknown): Promise<StreckenAntwort<AppStreckenMeldeErgebnis>>;
  auslassen(daten: unknown): Promise<StreckenAntwort<AppStreckenMeldeErgebnis>>;
}

export interface AppStreckenDeps {
  client: StreckenClient;
  /** Organisations-Vorgabe „workflows“. */
  erlaubt: () => boolean;
  sperrenGeaendert?: () => void;
}

const zwei = (n: number): string => String(n).padStart(2, "0");
function heuteOrt(): string {
  const d = new Date();
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
}

/** Wartende Zeilen je Strecke und Schritt, in der Reihenfolge der Strecke; aelteste Zeile zuerst. */
function fuerApp(items: StreckenFaelligEintrag[], strecken: Kontaktstrecke[], gekuerzt: boolean, heute: string): AppStreckenHeute {
  const platzStrecke = new Map(strecken.map((s, i) => [s.id, i]));
  const platzStufe = new Map(strecken.flatMap((s) => s.stufen.map((st, i) => [`${s.id}:${st.id}`, i] as const)));
  const gruppen = new Map<string, AppStreckenSchritt>();
  let zeichen = 0;
  for (const f of items) {
    if (f.zustand !== "warten") continue;
    const key = `${f.lead.streckeId}:${f.stufe.id}`;
    let g = gruppen.get(key);
    if (!g) {
      const vonAva = f.stufe.ausfuehrung === "ava";
      const erledigt = erledigtEreignisse(f.stufe);
      // Gespraechsergebnisse wie im Fenster: beim Anruf immer, sonst wenn „ergebnis“ den Schritt erledigt.
      const mitErgebnis = f.stufe.kanal === "telefon" || erledigt.includes("ergebnis");
      g = {
        streckeId: f.lead.streckeId,
        stufe: { id: f.stufe.id, name: f.stufe.name, kanal: f.stufe.kanal, kanalText: kanalName(f.stufe.kanal), ausfuehrung: vonAva ? "ava" : "mensch" },
        // Was AVA nach Freigabe selbst ausfuehrt, bestaetigt niemand von Hand.
        ereignisse: vonAva ? [] : erledigt.filter((e) => e !== "ergebnis").map((e) => ({ ereignis: e, text: gross(ereignisName(e)) })),
        ergebnisse: vonAva || !mitErgebnis ? [] : ANRUF_ERGEBNISSE.map((r) => ({ ergebnis: r, text: gross(ergebnisName(r)) })),
        leads: [],
      };
      gruppen.set(key, g);
    }
    const v = f.vorbereitet ?? null;
    let vorbereitet: AppStreckenLead["vorbereitet"] = null;
    if (v) {
      const passt = !v.entwurf || zeichen + v.entwurf.length <= APP_TEXT_ZEICHEN;
      if (v.entwurf && passt) zeichen += v.entwurf.length;
      vorbereitet = {
        ...(v.entwurf && passt ? { entwurf: v.entwurf } : {}),
        ...(v.entwurf && !passt ? { textFehlt: true as const } : {}),
        ...(v.link ? { link: v.link } : {}),
        ...(v.dokumentId ? { dokument: true as const } : {}),
        ...(v.am ? { am: v.am } : {}),
      };
    }
    g.leads.push({
      leadId: f.lead.id,
      companyId: f.lead.companyId,
      companyName: f.lead.companyName ?? null,
      personName: f.lead.personName ?? null,
      faelligAb: f.faelligAb,
      versuche: f.lead.stand?.[f.stufe.id]?.versuche ?? 0,
      vorbereitet,
    });
  }
  const schritte = [...gruppen.values()]
    .map((g) => ({ ...g, leads: [...g.leads].sort((a, b) => a.faelligAb.localeCompare(b.faelligAb)) }))
    .sort(
      (a, b) =>
        (platzStrecke.get(a.streckeId) ?? 9999) - (platzStrecke.get(b.streckeId) ?? 9999) ||
        (platzStufe.get(`${a.streckeId}:${a.stufe.id}`) ?? 9999) - (platzStufe.get(`${b.streckeId}:${b.stufe.id}`) ?? 9999),
    );
  const dabei = new Set(schritte.map((s) => s.streckeId));
  return {
    heute,
    strecken: strecken.filter((s) => dabei.has(s.id)).map((s) => ({ id: s.id, name: s.name, aktiv: s.aktiv })),
    schritte,
    gekuerzt,
  };
}

const schlank = (r: StreckenMeldeErgebnis): AppStreckenMeldeErgebnis => ({ neu: r.neu, fortschritt: r.fortschritt, satz: wirkungSatz(r.fortschritt.wirkung) });

/** Die Faelle der Web-App: was auf den Menschen wartet, Schritt bestaetigen, Schritt auslassen. */
export function streckenFuerApp(deps: AppStreckenDeps): AppStrecken {
  const schritte = streckenSchritte(deps.client, { ...(deps.sperrenGeaendert ? { sperrenGeaendert: deps.sperrenGeaendert } : {}) });
  const objekt = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  return {
    async faellig(daten) {
      // Abgeschaltet ist kein Fehler: Die Ansicht bleibt leer, gelesen wird nichts.
      if (!deps.erlaubt()) return { daten: { heute: heuteOrt(), abgeschaltet: true, strecken: [], schritte: [], gekuerzt: false } };
      return streckenAntwort(deps.erlaubt, async () => {
        const f = pruefe(appFilterSchema, ohneLeere(objekt(daten)));
        const limit = f.limit ?? APP_ZEILEN;
        const [r, strecken] = await Promise.all([
          schritte.faellig({ ...(f.streckeId ? { streckeId: f.streckeId } : {}), zustand: "warten", limit }),
          // Namen und Reihenfolge der Strecken sind Beiwerk; ohne sie bleibt die Liste brauchbar.
          deps.client.strecken().catch(() => [] as Kontaktstrecke[]),
        ]);
        return fuerApp(r.items, strecken, r.items.length >= limit, r.heute);
      });
    },
    melden(daten) {
      const d = objekt(daten);
      return streckenAntwort(deps.erlaubt, async () => schlank(await schritte.melden(d["leadId"], d["meldung"])));
    },
    auslassen(daten) {
      return streckenAntwort(deps.erlaubt, async () => {
        const a = pruefe(appAuslassenSchema, ohneLeere(objekt(daten)));
        return schlank(await schritte.melden(a.leadId, { kanal: a.kanal, stufe: a.stufe, ereignis: "uebersprungen", notiz: a.grund }));
      });
    },
  };
}
